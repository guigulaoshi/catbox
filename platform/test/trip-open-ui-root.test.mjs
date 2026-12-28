// 行程页独立启动：--serve 给旅行目录时只发生成好的页面目录，目录里别的文件拿不到
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const script = path.join(import.meta.dirname, '../../templates/trip-planner/compat/open-ui.mjs');
const freePort = () => new Promise(r => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

test('trip-planner --serve 旅行目录：不把整个目录发出来', { skip: !existsSync(script) && '独立导出的 platform 仓库不含外部模板' }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'trip-serve-'));
  let child;
  try {
    mkdirSync(path.join(dir, '.catbox', 'tabs', 'itinerary'), { recursive: true });
    writeFileSync(path.join(dir, '.catbox', 'tabs', 'itinerary', 'index.html'), '行程页');
    writeFileSync(path.join(dir, 'secret.txt'), '订单号');
    const port = await freePort();
    child = spawn(process.execPath, [script, '--serve', dir, '--port', String(port)], { stdio: 'ignore' });
    const get = p => fetch(`http://127.0.0.1:${port}${p}`);
    let page;
    for (let i = 0; i < 100 && !page; i++) page = await get('/').catch(() => new Promise(r => setTimeout(r, 50)));
    assert.equal(await page.text(), '行程页');
    assert.equal((await get('/secret.txt')).status, 404);
  } finally { child?.kill(); rmSync(dir, { recursive: true, force: true }); }
});
