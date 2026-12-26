// 编号、跳转地址、证书核对的把关：点点编号跑不出技能目录；等待页不跳外站；指纹不对的电脑收不到凭据；试用口不收别的域名
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { createSkills } from '../core/skills.mjs';
import { findCommand, withPath } from '../lib/os.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('技能编号写成 . 或 ..：移除、读说明都不认，目录原样在', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-guard-')), skillsDir = path.join(top, 'repo', 'skills');
  try {
    await mkdir(path.join(skillsDir, 'todo'), { recursive: true });
    await writeFile(path.join(skillsDir, 'todo', 'SKILL.md'), '---\nname: todo\ndescription: x\n---\n'); await writeFile(path.join(top, 'repo', 'SECRET.md'), '外面的');
    const s = createSkills({ skillsDir, home: path.join(top, 'user'), trash: path.join(top, 'Trash') });
    for (const id of ['.', '..']) await assert.rejects(s.remove(id), /编号不对/);
    assert.ok(existsSync(path.join(skillsDir, 'todo', 'SKILL.md')));
    const read = s.readFile || s.readSkillFile;
    if (read) {
      assert.ok(!JSON.stringify(await Promise.resolve(read('skill:..', 'SECRET.md')).catch(() => null))?.includes('外面的'));
      assert.ok(!JSON.stringify(await Promise.resolve(read('local:catbox/..\\..\\SECRET', 'SECRET.md')).catch(() => null))?.includes('外面的'));
    }
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('等待页：只跳站内和本机服务，夹着制表符、换行的外站地址不跳', () => {
  const src = readFileSync(path.join(plat, 'tabs/wait/wait.js'), 'utf8'), safe = new Function(`${/const safeTarget = .*/.exec(src)[0]}; return safeTarget;`)();
  for (const u of ['/svc/4400/', '/raw/a/b.html?x=1', 'http://127.0.0.1:4400/']) assert.equal(safe(u), u);
  for (const u of ['//evil.test', '/\\evil.test', '/\t/evil.test', '/\n/evil.test', '\t//evil.test', 'https://evil.test', 'javascript:alert(1)']) assert.equal(safe(u), '', JSON.stringify(u));
});

const openssl = findCommand('openssl', withPath(process.env));
test('配对测试的请求：证书指纹对不上，凭据一个字也不发出去', { skip: !openssl && '没有 openssl' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-pin-')), key = path.join(top, 'k.pem'), cert = path.join(top, 'c.pem');
  execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=x'], { stdio: 'ignore' });
  let got = '';
  const srv = tls.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, s => { s.on('error', () => {}); s.on('data', d => { got += d; s.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok'); }); });
  srv.on('tlsClientError', () => {});
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    const { request } = await import('./release/_remote.mjs'), base = `https://127.0.0.1:${srv.address().port}`;
    await assert.rejects(request(base, '/', { cookie: 'topsecret', pin: 'ab'.repeat(32) }), /指纹对不上/);
    assert.equal(got, '');
    const pin = (await request(base, '/')).pin; got = '';
    assert.equal((await request(base, '/', { cookie: 'topsecret', pin })).text, 'ok');
    assert.match(got, /topsecret/);
  } finally { srv.close(); await rm(top, { recursive: true, force: true }); }
});

const stagingWeb = path.join(plat, '..', 'templates', 'media', 'media', 'scripts', 'staging-web.mjs');
test('自媒体试用口：域名不是本机的请求一律不给', { skip: !existsSync(stagingWeb) && '没有自媒体模板' }, async () => {
  const port = await new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const child = spawn(process.execPath, [stagingWeb, String(port)], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  try {
    await new Promise(r => child.stdout.once('data', r));
    const ask = Host => new Promise((r, j) => http.get({ host: '127.0.0.1', port, path: '/topbar.js', headers: { Host } }, x => { x.resume(); r(x.statusCode); }).on('error', j));
    assert.equal(await ask('evil.test'), 403);
    assert.equal(await ask(`127.0.0.1:${port}`), 200);
  } finally { child.kill(); }
});
