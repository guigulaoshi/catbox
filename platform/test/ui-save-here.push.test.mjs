// 存进手机的进度回到要存的那一页：外壳替页面跟安卓 App 说好，App 每有进展报回那个框；取消只认要存的那个框；框关了、换了页面就不接，由 App 自己弹；旧的 App 直接说不行
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('外壳接存进手机的进度：答应、一路报回、取消、框没了交回 App；旧的 App 不答应', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await shellBox([{ id: 'a', name: '甲', tabs: [{ id: 'film', name: '成片', file: 'film.html' }] }]), page = await browser.newPage();
  await writeFile(path.join(s.top, 'a', 'film.html'), '<!doctype html><h1>成片</h1><script>window.got = []; addEventListener("message", e => { if (["save-here", "download"].includes(e.data?.catbox)) got.push(e.data); });</script>');
  // 假的 App：记下叫了什么；methods 去掉 save.here 就是旧的 App
  await page.addInitScript(() => { if (window !== top) return; window.asked = []; window.methods = ['save.here', 'save.cancel']; window.CatboxAndroid = { capabilities: () => JSON.stringify({ version: 2, methods: window.methods }), callSync: (m, p) => { if (m.startsWith('save.')) window.asked.push([m, JSON.parse(p).url]); return JSON.stringify({ ok: true, data: m.startsWith('save.') ? true : null }); }, call() {} }; });
  try {
    await page.goto(`${s.base}/?lang=zh`); await page.waitForFunction(() => document.querySelector('[data-id="a"]'));
    // 框就挂在外壳里，里面再套一层，跟真的一样隔着几层
    await page.evaluate(src => { const f = document.createElement('iframe'); f.id = 'outer'; f.srcdoc = `<iframe id="film" src="${src}"></iframe>`; document.body.append(f); }, `/raw/${encodeURIComponent('a')}/film.html`);
    const film = async () => { await page.waitForFunction(() => document.getElementById('outer')?.contentDocument?.getElementById('film')?.contentWindow?.got); return page.frames().find(f => f.url().endsWith('/film.html')); };
    let f = await film();
    const url = `${s.base}/dl/final.mp4?download=1`, tell = d => page.evaluate(x => window.catboxSave(x), { url, loaded: 0, total: 100, ...d }), say = (at, d) => at.evaluate(x => top.postMessage(x, location.origin), d);
    const heard = (at, n) => at.waitForFunction(k => got.length >= k, n).then(() => at.evaluate(() => got.splice(0)));
    assert.equal(await tell({ state: 'downloading' }), false, '没人要的不接');
    await say(f, { catbox: 'save-here', url }); assert.deepEqual(await heard(f, 1), [{ catbox: 'save-here', url, ok: true }]);
    assert.deepEqual(await page.evaluate(() => asked.splice(0)), [['save.here', url]]);
    assert.equal(await tell({ state: 'downloading', loaded: 40 }), true); assert.deepEqual(await heard(f, 1), [{ catbox: 'download', url, state: 'downloading', loaded: 40, total: 100 }]);
    // 取消：别的框发的不算
    await page.evaluate(u => window.postMessage({ catbox: 'save-cancel', url: u }, '*'), url); await say(f, { catbox: 'save-cancel', url });
    await page.waitForFunction(() => asked.length); assert.deepEqual(await page.evaluate(() => asked.splice(0)), [['save.cancel', url]]);
    assert.equal(await tell({ state: 'cancelled' }), true); assert.equal((await heard(f, 1))[0].state, 'cancelled'); assert.equal(await tell({ state: 'downloading' }), false, '完了就不记着');
    // 页面重新载入过：里面不认得这次了
    await say(f, { catbox: 'save-here', url }); await heard(f, 1); await f.evaluate(() => { window.old = 1; location.reload(); }).catch(() => {}); await page.waitForFunction(() => { const w = document.getElementById('outer').contentDocument.getElementById('film').contentWindow; return !w.old && w.got; }); f = await film(); assert.equal(await tell({ state: 'downloading' }), false, '换了页面');
    // 框整个没了
    await say(f, { catbox: 'save-here', url }); await heard(f, 1); await page.evaluate(() => document.getElementById('outer').remove()); assert.equal(await tell({ state: 'done' }), false, '框没了');
    // 旧的 App
    await page.evaluate(src => { window.asked = []; window.methods = ['app.info']; const f = document.createElement('iframe'); f.id = 'outer'; f.srcdoc = `<iframe id="film" src="${src}"></iframe>`; document.body.append(f); }, `/raw/${encodeURIComponent('a')}/film.html`);
    f = await film(); await say(f, { catbox: 'save-here', url }); assert.equal((await heard(f, 1))[0].ok, false); assert.deepEqual(await page.evaluate(() => asked), []);
  } finally { await page.close(); await s.close(); }
});
