// 模拟测试量性能的脚本（skills/catbox-test-user/scripts/perf.mjs）：藏着还在画的页面点得出名字，停了的不误报；量完不留东西
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openBrowser } from './_browser.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills', 'catbox-test-user', 'scripts', 'perf.mjs');
const browser = existsSync(script) ? await openBrowser() : null;
test.after(() => browser?.close());

test('藏着还在画的点得出名字；停画的、露着的不报', { skip: !existsSync(script) ? '公开版不带这个技能' : browser ? false : '这台机器没装 Playwright' }, async () => {
  const { probe } = await import(pathToFileURL(script));
  const loop = '<script>(function t(){requestAnimationFrame(t)})()</script>', srv = http.createServer((q, r) => { r.setHeader('Content-Type', 'text/html'); r.end(q.url === '/f' ? loop : '<iframe name="shown" src="/f"></iframe><iframe name="bad" src="/f" data-off style="visibility:hidden"></iframe><iframe name="rest" src="/f" data-off style="content-visibility:hidden"></iframe>'); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const page = await browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${srv.address().port}/`);
    const r = await page.evaluate(probe, 800);
    assert.deepEqual(r.藏着还在画, ['bad']);
    assert.ok(r.页面.find(x => x.名字 === 'shown').每秒画 > 10); assert.equal(r.页面.length, 4);
    assert.ok(await page.evaluate(() => /native code/.test(String(requestAnimationFrame))), '量完还原');
  } finally { await page.close(); srv.close(); }
});
