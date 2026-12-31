// 外面的口按需开：没配过设备、没开网页版、没有在等的配对码时不监听
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDevices } from '../lib/devices.mjs';
import { createSiteGate } from '../lib/site-gate.mjs';

const listening = port => new Promise(r => { const s = net.connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); r(true); }); s.once('error', () => r(false)); });
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

test('外面的口：没设备不开；有配对码、网页版、配过的设备就开；都没了，留一会就关', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-sitegate-'));
  let t = 1e12;
  const server = http.createServer((q, r) => r.end('ok'));
  let gate;
  const devices = createDevices({ file: path.join(dir, 'devices.json'), now: () => t, onChange: () => void gate.sync(), onCode: () => void gate.sync() });
  const port = await freePort();
  gate = createSiteGate({ server, port, host: '127.0.0.1', need: () => devices.needSite() });
  try {
    assert.equal(await gate.sync(), false);
    assert.equal(await listening(port), false, '新装：没设备不监听');
    const code = devices.newCode();
    assert.equal(await gate.sync(), true);
    assert.equal(await listening(port), true, '生成配对码就开');
    t += 11 * 60e3;
    assert.equal(await gate.sync(), false, '配对码过期、没人配上就关');
    assert.equal(await devices.pair(code, 'x'), '', '过期的码配不上');
    const token = await devices.pair(devices.newCode(), '手机');
    assert.ok(token);
    assert.equal(await gate.sync(), true, '配过对的设备在就开着');
    const [d] = await devices.list();
    await devices.remove(d.id);
    assert.equal(await gate.sync(), true, '刚移除最后一台：先留着，让那台看到要重新配对');
    t += 11 * 60e3;
    assert.equal(await gate.sync(), false, '过一会没有新的就关');
    await devices.setWeb({ enabled: true });
    assert.equal(await gate.sync(), true, '开网页版就开');
    await devices.setWeb({ enabled: false });
    assert.equal(await gate.sync(), false);
    assert.equal(await listening(port), false);
  } finally { server.close(); await rm(dir, { recursive: true, force: true }); }
});

test('外面的口：端口被占时只记日志、不让主服务挂', async () => {
  const port = await freePort();
  const busy = net.createServer().listen(port, '127.0.0.1');
  await new Promise(r => busy.once('listening', r));
  const logs = [];
  const gate = createSiteGate({ server: http.createServer(), port, host: '127.0.0.1', need: () => true, log: m => logs.push(m) });
  try {
    assert.equal(await gate.sync(), false);
    assert.match(logs.join(), /开不了/);
  } finally { busy.close(); }
});

test('外面的口：关的时候有请求在回，回完就断，不等长连接到时；一直不完的到点断开，马上能重开；开着时长连接照旧保留', async () => {
  let need = true, finish; const hung = [];
  const server = http.createServer((q, r) => { if (q.url === '/slow') finish = () => r.end('ok'); else if (q.url === '/hang') hung.push(r); else r.end('ok'); });
  server.keepAliveTimeout = 65000; server.headersTimeout = 70000;
  const port = await freePort(), gate = createSiteGate({ server, port, host: '127.0.0.1', need: () => need, graceMs: 100 });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const get = p => new Promise((resolve, reject) => { const q = http.get({ host: '127.0.0.1', port, path: p, agent }, r => { r.resume(); r.on('end', () => resolve(q.reusedSocket)); }); q.on('error', reject); });
  try {
    await gate.sync();
    await get('/'); assert.equal(await get('/'), true, '长连接照旧接着用');
    for (const slow of ['/slow', '/hang']) {
      need = true; await gate.sync();
      const asked = get(slow).catch(() => 'cut');
      for (let i = 0; i < 500 && !(slow === '/slow' ? finish : hung.length); i++) await new Promise(r => setTimeout(r, 5));
      need = false; const shut = gate.sync();
      if (slow === '/slow') { finish(); assert.notEqual(await asked, 'cut', '正在回的回完'); }
      const t0 = Date.now(); await shut;
      assert.ok(Date.now() - t0 < 5000, '不等 65 秒');
      if (slow === '/hang') assert.equal(await asked, 'cut');
      need = true; assert.equal(await gate.sync(), true, '马上能重开');
    }
  } finally { agent.destroy(); server.closeAllConnections(); server.close(); }
});
