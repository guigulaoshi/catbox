// 桌面外壳：框里要去别的地址时放行、交给系统浏览器还是拦下（app/nav-guard.mjs）；外壳自己的字跟界面语言走（app/lang.mjs）
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLang } from '../app/lang.mjs';
import { frameNav } from '../app/nav-guard.mjs';
import { menuHead } from '../app/os-shell.mjs';
import { quitLines } from '../app/quit.mjs';

const origin = 'http://127.0.0.1:4500', inside = u => { try { return ['127.0.0.1', 'localhost'].includes(new URL(u).hostname) && u.startsWith('http:'); } catch { return false; } };
const go = (url, from, more = {}) => frameNav({ url, from, origin, inside, ...more });
const OUT = 'https://out.example/a', PAGE = 'http://127.0.0.1:9300/page';

test('框头一次载入（含 about:blank 换过去、嵌套框、载入中被转走）：放行，绝不弹浏览器', () => {
  for (const from of ['', 'about:blank']) {
    assert.equal(go(OUT, from), 'allow');
    assert.equal(go(OUT, from, { redirect: true }), 'allow');
    assert.equal(go('tel:+10000000000', from), 'block', '页面自己拨的不算');
  }
});

test('已经载入页面的框去外站（点开、srcdoc 里点、被转走）：交给系统浏览器；本机的、能嵌的照常', () => {
  for (const from of [PAGE, 'about:srcdoc', 'https://ads.example/x']) assert.equal(go(OUT, from), 'external');
  assert.equal(go(OUT, PAGE, { redirect: true }), 'external');
  assert.equal(go('mailto:a@b.example', PAGE), 'external');
  for (const ok of ['http://127.0.0.1:9400/x', 'https://localhost:9400/x', 'data:text/html,x', 'about:blank', 'https://www.youtube.com/embed/x', 'https://www.youtube-nocookie.com/embed/x', 'https://www.google.com/maps/embed?pb=1', 'https://maps.google.com/maps?q=x&output=embed', 'https://www.google.com/maps?q=x&output=embed']) assert.equal(go(ok, PAGE), 'allow', ok);
  for (const no of ['https://www.youtube.com/watch?v=x', 'https://www.google.com/maps?q=x', 'https://www.google.com/maps?q=x#&output=embed']) assert.equal(go(no, PAGE), 'external', no);
});

test('对话页里的外链一律拦，能嵌的也不例外；最外层只管从自己的页面被转去外站的', () => {
  assert.equal(go('https://www.youtube.com/embed/x', `${origin}/term/chat?id=a`), 'external');
  assert.equal(go(OUT, `${origin}/`, { main: true }), 'allow', '点链接有 will-navigate 管');
  assert.equal(go(OUT, `${origin}/`, { main: true, redirect: true }), 'external');
  assert.equal(go(OUT, 'data:text/html,x', { main: true, redirect: true }), 'allow');
});

test('外壳的字：没记过看系统语言，页面报来的记住；菜单、退出前那几行跟着换', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-lang-')), file = path.join(dir, 'x', 'lang');
  try {
    const at = locale => createLang({ file, locale: () => locale });
    assert.deepEqual(['zh-TW', 'en-US', 'fr', ''].map(l => at(l).cur), ['zh', 'en', 'en', 'en']);
    const l = at('zh-CN');
    assert.equal(l.set('zh-CN'), false, '本来就是中文');
    assert.equal(l.set(''), false);
    assert.equal(l.set('en'), true);
    assert.equal(at('zh-CN').cur, 'en', '下次打开还记得');
    const HAN = /[\u4e00-\u9fff]/;
    assert.doesNotMatch(JSON.stringify([quitLines({ work: [{ id: 'a' }], chats: [{ name: 'B' }, {}] }, l.t), menuHead(() => {}, l.t)]), HAN);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('main.mjs、os-shell.mjs 里给用户看的菜单、对话框、通知、窗口标题都分中英文', async () => {
  // 报给主服务的崩溃记录（label 以 CatBox 开头）是数据，不算
  const plain = /(?:\b(?:title|content|message|buttonLabel): |\blabel: (?!['`]CatBox )|(?:notifyShell|setBadge)\()['`][^'`]*[\u4e00-\u9fff]/;
  for (const f of ['main.mjs', 'os-shell.mjs']) {
    const src = await readFile(new URL(`../app/${f}`, import.meta.url), 'utf8');
    assert.deepEqual(src.split('\n').filter(l => plain.test(l.replace(/^\s*\/\/.*$/, ''))).map(l => l.trim().slice(0, 120)), [], f);
  }
});
