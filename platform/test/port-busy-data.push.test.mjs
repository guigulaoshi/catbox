// 端口上已经有一份主服务时又起一份：它不搬数据（会把正在用的那份的设置搬走），等不到端口就退
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('端口被占着：设置一份都没搬，说明原因后退出', { timeout: 60000 }, async t => {
  const top = mkdtempSync(path.join(tmpdir(), 'port-busy-')), home = path.join(top, 'runtime'), data = path.join(top, 'chats', '.catbox');
  for (const d of [home, data]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(home, 'theme.json'), '{"mode":"dark"}');
  const busy = net.createServer(s => s.destroy());
  await new Promise(r => busy.listen(0, '127.0.0.1', r));
  let p;
  t.after(() => { p?.kill('SIGKILL'); busy.close(); rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  p = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'server.mjs')], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CATBOX_STAGING: '1', CATBOX_HOME: home, CATBOX_DATA: data, CATBOX_CHATS: path.join(top, 'chats'), CATBOX_PORT: String(busy.address().port), CUPS_SERVER: '127.0.0.1:9' } });
  let said = ''; for (const s of [p.stdout, p.stderr]) s.on('data', d => { said += d; });
  assert.equal(await new Promise(r => p.once('close', r)), 1, said);
  assert.match(said, /被占着，主服务没起/);
  assert.ok(existsSync(path.join(home, 'theme.json')) && !existsSync(path.join(data, 'theme.json')));
});
