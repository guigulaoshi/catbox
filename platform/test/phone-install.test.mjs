// bin/phone.mjs：用 adb 把安卓 App 装到 USB 手机上并带入配对；没手机、没授权时说清楚下一步、退出码不是 0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/phone.mjs');

test('装手机 App：装上、要配对码、带进 App；没手机、没允许调试时给下一步', { skip: process.platform === 'win32' ? '假 adb 用的是 shebang 脚本' : false }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'phone-'));
  const log = path.join(top, 'calls.txt'), state = path.join(top, 'devices.txt'), adb = path.join(top, 'adb');
  await writeFile(adb, `#!${process.execPath}\nconst fs=require('fs');fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(process.argv.slice(2))+'\\n');\nconst a=process.argv.slice(2);\nif(a[0]==='devices'){process.stdout.write('List of devices attached\\n'+fs.readFileSync(${JSON.stringify(state)},'utf8'));}\nelse if(a.includes('install')){process.stdout.write('Performing Streamed Install\\nSuccess\\n');}\n`);
  await chmod(adb, 0o755);
  await writeFile(path.join(top, 'CatBox.apk'), 'apk');
  let link = 'https://mac.x.ts.net:4502/p/abc';
  const server = http.createServer((req, res) => {
    if (req.url !== '/api/devices/pair') { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ links: [link], pin: 'f'.repeat(64), name: "Lee's Mac; rm -rf" }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const cleanEnv = { ...process.env, CATBOX_ADB: adb, CATBOX_HOME: top, CATBOX_PORT: String(server.address().port) };
  delete cleanEnv.CATBOX_API;
  delete cleanEnv.CATBOX_LOCK_API;
  const go = () => new Promise(r => execFile(process.execPath, [script, '--apk', path.join(top, 'CatBox.apk')], { env: cleanEnv }, (err, out, errOut) => r({ code: err?.code ?? 0, out: out + errOut })));
  try {
    await writeFile(state, '');
    let r = await go();
    assert.equal(r.code, 1); assert.match(r.out, /USB 调试/);
    await writeFile(state, 'ABC123\tunauthorized\n');
    r = await go();
    assert.equal(r.code, 1); assert.match(r.out, /点「允许」/);
    await writeFile(state, 'ABC123\tdevice\nemulator-5554\tdevice\n');
    await writeFile(log, '');
    r = await go();
    assert.equal(r.code, 0, r.out); assert.match(r.out, /配好了/); assert.match(r.out, /人在外面也能用/);
    const calls = (await readFile(log, 'utf8')).trim().split('\n').map(l => JSON.parse(l));
    assert.ok(calls.some(c => c.join(' ') === `-s ABC123 install -r ${path.join(top, 'CatBox.apk')}`), '装到真手机上，不装模拟器');
    const start = calls.find(c => c.includes('am'));
    assert.deepEqual(start.slice(-9), ['--es', 'links', 'https://mac.x.ts.net:4502/p/abc', '--es', 'pin', 'f'.repeat(64), '--es', 'name', "'Lees Mac rm -rf'"], '带上电脑名：手机上的 shell 会再拆一遍参数，只留字母数字空格、套单引号');
    assert.ok(start.includes('https://mac.x.ts.net:4502/p/abc'));
    // 没有域名、只有 Tailscale 给的地址也算连着；局域网地址不算
    link = 'https://100.101.2.3:4502/p/abc'; assert.match((await go()).out, /人在外面也能用/);
    for (link of ['https://192.168.1.5:4502/p/abc', 'https://100.10.2.3:4502/p/abc']) assert.match((await go()).out, /只能在同一个 Wi/);
  } finally { server.close(); await rm(top, { recursive: true, force: true }); }
});

test('withLock：对端返回的 200 JSON 既无 ok 也无 ticket（非锁服务）时直接放行，不陷入死循环', async () => {
  const { withLock } = await import('../lib/lock-client.mjs');
  let calls = 0;
  const ran = await withLock('adb:demo', '装机', () => 'done', {
    api: 'http://127.0.0.1:1',
    fetchImpl: async () => { calls++; return { ok: true, status: 200, json: async () => ({ links: [] }) }; },
  });
  assert.equal(ran, 'done');
  assert.equal(calls, 1);
});
