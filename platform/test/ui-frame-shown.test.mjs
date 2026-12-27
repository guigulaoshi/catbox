// 外壳告诉右栏每个页面自己露没露出来（{ catbox: 'shown', on }）：切走的页面只是 visibility 藏起来，页面里自己看不出
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('右栏页面：露出来的收到 on: true，切走的、手机上划出屏幕的收到 on: false，变了才发', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-shown-'));
  const home = path.join(top, 'home'), proj = path.join(top, 'p');
  await mkdir(home, { recursive: true }); await mkdir(path.join(proj, '.catbox'), { recursive: true });
  // 页面把收到的 shown 消息记下来；跨域读不到，外壳发 'x' 时把记下的回报给外壳
  const site = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><body>${req.url}<script>window.got=[];addEventListener('message',e=>{if(e.data&&e.data.catbox==='shown')got.push(e.data.on);if(e.data==='x')parent.postMessage({k:location.pathname,v:got},'*')})</script>`); });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const u = `http://127.0.0.1:${site.address().port}`;
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'p', dir: proj }]));
  await writeFile(path.join(proj, '.catbox', 'chat.json'), JSON.stringify({ id: 'p', name: '两页', tabs: [{ name: '甲页', url: `${u}/a` }, { name: '乙页', url: `${u}/b` }] }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const read = which => page.evaluate(w => new Promise(done => { const f = [...document.querySelectorAll('#views iframe')].find(x => (x.getAttribute('src') || '').includes(w)); if (!f) return done(null); const h = e => { if (e.data?.k === w) { removeEventListener('message', h); done(e.data.v); } }; addEventListener('message', h); f.contentWindow.postMessage('x', '*'); setTimeout(() => done('none'), 200); }), which);
  // 按时间等，不按次数：页面还没建出来时 read 当场回 null，机器忙时数几十次也就一眨眼
  const until = async (which, want) => { let g; for (const end = Date.now() + 15000; Date.now() < end;) { g = await read(which); if (JSON.stringify(g) === JSON.stringify(want)) return g; await new Promise(r => setTimeout(r, 20)); } return g; };
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.click('.node[data-id="p"] button.name');
    assert.deepEqual(await until('/a', [true]), [true], '露着的那页载入后收到 on: true');
    await page.click('#tabs button:nth-child(2)');
    assert.deepEqual(await until('/a', [true, false]), [true, false], '切走收到 on: false');
    assert.deepEqual(await until('/b', [true]), [true], '切过去的收到 on: true');
    // 再让外壳检查一遍（它每 250 毫秒、切到前台时都会查）：没变就不该再发
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    assert.deepEqual(await until('/b', [true]), [true], '没变不重复发');
    // 手机布局：划到对话那一栏，右栏页面只是挪出屏幕，也要收到 on: false；划回来收到 on: true（缩窗口时可能多报一两次，只看最近一次）
    const last = async (which, want) => { let g; for (const end = Date.now() + 8000; Date.now() < end && (g = await read(which))?.at?.(-1) !== want;); return g?.at?.(-1); };
    await page.setViewportSize({ width: 390, height: 800 });
    await page.click('#mtop .mtop-tabs button[data-pane="right"]');
    assert.equal(await last('/b', true), true, '手机上右栏露着');
    await page.click('#mtop .mtop-tabs button[data-pane="mid"]');
    assert.equal(await last('/b', false), false, '划到对话栏收到 on: false');
    await page.click('#mtop .mtop-tabs button[data-pane="right"]');
    assert.equal(await last('/b', true), true, '划回来收到 on: true');
  } finally {
    await page.close(); box.server.closeAllConnections?.(); box.server.close(); site.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
