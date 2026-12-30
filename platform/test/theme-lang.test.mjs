// 默认语言：全新安装第一次打开按浏览器定并记下来；已有设置（含老安装没写语言的）不动
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserLang, createTheme } from '../core/theme.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
async function i18n(home, accept) {
  const theme = createTheme({ dataDir: home, root });
  let out = '';
  const res = { writeHead() {}, end(s) { out = s; } };
  await theme.handle({ req: { method: 'GET', headers: accept ? { 'accept-language': accept } : {} }, res, url: new URL('http://x/i18n.js'), send() {}, body: async () => ({}) });
  return /window\.CATBOX_LANG = "(\w+)"/.exec(out)?.[1];
}
const saved = home => readFile(path.join(home, 'theme.json'), 'utf8').then(JSON.parse).catch(() => null);

test('浏览器语言：中文系用中文，别的用英文', () => {
  assert.equal(browserLang('zh-CN,zh;q=0.9,en;q=0.8'), 'zh');
  assert.equal(browserLang('zh-TW'), 'zh');
  assert.equal(browserLang('en-US,en;q=0.9'), 'en');
  assert.equal(browserLang('ja-JP'), 'en');
  assert.equal(browserLang(''), '');
});

test('全新安装：第一次打开按浏览器定并记下；之后换浏览器也不变；老安装没写语言的照旧中文', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'theme-lang-'));
  try {
    const fresh = path.join(top, 'a');
    await (await import('node:fs/promises')).mkdir(fresh);
    assert.equal(await i18n(fresh, ''), 'zh', '没带语言（程序来取）不定');
    assert.equal(await saved(fresh), null, '也不记');
    assert.equal(await i18n(fresh, 'en-US,en;q=0.9'), 'en');
    assert.deepEqual(await saved(fresh), { lang: 'en' });
    assert.equal(await i18n(fresh, 'zh-CN'), 'en', '记下以后不跟着换');
    const old = path.join(top, 'b');
    await (await import('node:fs/promises')).mkdir(old);
    await writeFile(path.join(old, 'theme.json'), JSON.stringify({ mode: 'dark' }));
    assert.equal(await i18n(old, 'en-US'), 'zh', '老安装没写语言的是中文');
    assert.deepEqual(await saved(old), { mode: 'dark' });
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('装的时候 setup.mjs --lang 定语言：写进设置、留着皮肤，之后哪个浏览器先来都不改；不认得的值报错', async () => {
  const { spawnSync } = await import('node:child_process');
  const home = await mkdtemp(path.join(tmpdir(), 'theme-setup-'));
  const setup = (...a) => spawnSync(process.execPath, [path.join(root, 'bin', 'setup.mjs'), '--check', ...a], { env: { ...process.env, CATBOX_HOME: home }, encoding: 'utf8' });
  try {
    await writeFile(path.join(home, 'theme.json'), JSON.stringify({ mode: 'dark' }));
    setup('--lang', 'zh');
    assert.deepEqual(await saved(home), { mode: 'dark', lang: 'zh' });
    assert.equal(await i18n(home, 'en-US,en;q=0.9'), 'zh', '英文浏览器（手机、Agent 预览栏）先来也不改');
    setup('--lang=en');
    assert.equal((await saved(home)).lang, 'en');
    const bad = setup('--lang', 'fr');
    assert.equal(bad.status, 2);
    assert.equal((await saved(home)).lang, 'en', '报错时不动');
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('theme.json 损坏时：GET /i18n.js 不自动覆写，用户显式 POST /api/theme 返回 200 并自愈覆写', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'theme-heal-'));
  try {
    const file = path.join(home, 'theme.json');
    await writeFile(file, '{bad');
    assert.equal(await i18n(home, 'en-US,en;q=0.9'), 'zh');
    assert.equal(await readFile(file, 'utf8'), '{bad', 'GET /i18n.js 不自动覆盖损坏文件');
    const mod = createTheme({ dataDir: home, root });
    let status = 0, out = null;
    await mod.handle({
      req: { method: 'POST', headers: {} },
      res: {},
      url: new URL('http://127.0.0.1:4500/api/theme'),
      body: async () => ({ mode: 'light', lang: 'en' }),
      send: (s, v) => { status = s; out = v; },
    });
    assert.equal(status, 200);
    assert.deepEqual(out, { mode: 'light', lang: 'en' });
    assert.deepEqual(await saved(home), { mode: 'light', lang: 'en' });
    // 非字符串 mode（单元素数组或原型属性名）一律回退空串，不污染 theme.json
    await mod.handle({
      req: { method: 'POST', headers: {} },
      res: {},
      url: new URL('http://127.0.0.1:4500/api/theme'),
      body: async () => ({ mode: ['dark'], lang: ['en'] }),
      send: (s, v) => { status = s; out = v; },
    });
    assert.equal(status, 200);
    assert.deepEqual(out, { mode: '', lang: 'zh' });
    await mod.handle({
      req: { method: 'POST', headers: {} },
      res: {},
      url: new URL('http://127.0.0.1:4500/api/theme'),
      body: async () => ({ mode: 'toString' }),
      send: (s, v) => { status = s; out = v; },
    });
    assert.deepEqual(out, { mode: '', lang: 'zh' });
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('「提示提交问题」：默认开；关掉存下来、样式里把卡片藏起来，换语言皮肤不丢；再打开就跟没关过一样', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'theme-issue-'));
  try {
    const mod = createTheme({ dataDir: home, root });
    const post = async got => { let out; await mod.handle({ req: { method: 'POST', headers: {} }, res: {}, url: new URL('http://127.0.0.1:4500/api/theme'), body: async () => got, send: (s, v) => { out = v; } }); return out; };
    const css = async () => { let out = ''; await mod.handle({ req: { method: 'GET', headers: {} }, res: { writeHead() {}, end: s => { out = String(s); } }, url: new URL('http://127.0.0.1:4500/theme.css') }); return out; };
    assert.deepEqual(await post({ lang: 'zh' }), { mode: '', lang: 'zh' });
    assert.doesNotMatch(await css(), /issuecard/);
    assert.deepEqual(await post({ issueCard: false }), { mode: '', lang: 'zh', issueCard: false });
    assert.match(await css(), /\.issuecard, \.issueraw \{ display: none !important; \}/);
    assert.deepEqual(await post({ mode: 'dark', lang: 'en' }), { mode: 'dark', lang: 'en', issueCard: false });
    assert.match(await css(), /issuecard/);
    assert.deepEqual(await saved(home), { mode: 'dark', lang: 'en', issueCard: false });
    assert.deepEqual(await post({ issueCard: true }), { mode: 'dark', lang: 'en' });
    assert.deepEqual(await saved(home), { mode: 'dark', lang: 'en' });
  } finally { await rm(home, { recursive: true, force: true }); }
});
