// 慢网第一次打开：翻译脚本没变回 304，登录页、欢迎页、预存清单用的标志是小图，不带几百 KB 的原图
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { shellBox } from './_shell.mjs';

const web = f => new URL(`../web/${f}`, import.meta.url), text = f => readFile(web(f), 'utf8');

test('/i18n.js：没变回 304，换了语言就是新的', async () => {
  const s = await shellBox([]), get = (tag = '') => fetch(`${s.base}/i18n.js`, { headers: { 'Accept-Language': 'en', ...(tag ? { 'If-None-Match': tag } : {}) } });
  try {
    const a = await get(), tag = a.headers.get('etag');
    assert.match(await a.text(), /CATBOX_LANG = "en"/);
    const same = await get(tag);
    assert.equal(same.status, 304); assert.equal((await same.arrayBuffer()).byteLength, 0);
    await fetch(`${s.base}/api/theme`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: '{"lang":"zh"}' });
    const b = await get(tag);
    assert.equal(b.status, 200); assert.match(await b.text(), /CATBOX_LANG = "zh"/);
  } finally { await s.close(); }
});

test('第一次打开用到的标志都是小图，取得到', async () => {
  const s = await shellBox([]);
  try {
    const welcome = JSON.parse(await text('chat-welcome.json')).catbox.logo, core = /const CORE_URLS = (.+);/.exec(await text('sw.js'))[1];
    for (const [where, t] of [['登录页', await text('pair.html')], ['外壳', await text('shell.html')], ['欢迎页', welcome], ['预存清单', core]]) {
      assert.match(t, /\/logo-small\.png/, where); assert.doesNotMatch(t, /\/logo\.svg/, where);
    }
    for (const f of ['logo-small.png', 'cat-default-small.png']) {
      const r = await fetch(`${s.base}/${f}`);
      assert.equal(r.headers.get('content-type'), 'image/png', f);
      assert.ok((await r.arrayBuffer()).byteLength === (await stat(web(f))).size, f);
      assert.ok((await stat(web(f))).size < 60 * 1024, f);
    }
    // 没图标的对话用的空纸箱也是小图：外壳、图标接口、预存清单都不引用 262 KB 的原图
    assert.match(core, /\/cat-default-small\.png/); assert.doesNotMatch(await text('shell.js'), /\/cat-default\.svg/);
    const ic = await fetch(`${s.base}/api/chat/icon?id=nobody`, { redirect: 'manual' }); assert.equal(ic.headers.get('location'), '/cat-default-small.png');
  } finally { await s.close(); }
});
