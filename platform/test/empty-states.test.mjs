// 不把原始错误露给用户：生成型页面（tabs.file）缺文件时给模板的默认空白页（没有就给平台说明页），接口请求照旧回 JSON；
// 所有模板的 tabs.file 都必须声明 empty，且文件存在。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFiles } from '../core/files.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('规范：模板的生成型页面（tabs.file）都带默认空白页 empty', async () => {
  for (const name of await readdir(path.join(repo, 'templates')).catch(() => [])) {
    const file = path.join(repo, 'templates', name, 'template.json');
    const cfg = JSON.parse(await readFile(file, 'utf8').catch(() => 'null'));
    for (const u of Array.isArray(cfg?.tabs) ? cfg.tabs : []) {
      if (!u?.file) continue;
      assert.ok(typeof u.empty === 'string' && u.empty, `templates/${name} 的「${u.name}」生成到对话目录里，要在 template.json 声明 empty（默认空白页）`);
      assert.ok((await stat(path.join(repo, 'templates', name, u.empty)).catch(() => null))?.isFile(), `templates/${name} 的 empty 文件不存在：${u.empty}`);
    }
  }
});

test('缺文件：页面给应用空白页或平台说明页，接口给 JSON', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'empty-'));
  const dir = path.join(root, 'trip'), tpl = path.join(root, 'tpl'), blank = path.join(tpl, 'empty.html');
  await mkdir(dir, { recursive: true }); await mkdir(tpl);
  await writeFile(path.join(root, 'outside.txt'), '模板外面的东西');
  const linked = await symlink('../outside.txt', path.join(tpl, 'out.html')).then(() => true, () => false);   // Windows 上没权限建就不验这一样
  await writeFile(blank, '<html><body><h1>{{name}}</h1></body></html>');
  const nodes = {
    v: { id: 'v', name: '软链', dir, templateDir: tpl, tabs: [{ name: '页', url: '/raw/v/site/index.html', emptyFile: path.join(tpl, 'out.html') }] },
    t: { id: 't', name: "京都<之旅>'s", dir, templateDir: tpl, tabs: [{ name: '行程', url: '/raw/t/site/dist/index.html', emptyFile: blank }] },
    u: { id: 'u', name: '没空白页', dir, tabs: [{ name: '页', url: '/raw/u/site/index.html' }] },
  };
  const files = createFiles({ tree: { find: async id => nodes[id] || null } });
  const call = async (p, accept) => {
    let out = { status: 0, headers: {}, body: '' };
    const res = { writeHead: (s, h) => { out.status = s; out.headers = h || {}; }, end: b => { out.body = String(b || ''); } };
    const send = (s, j) => { out = { status: s, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(j) }; };
    await files.handle({ req: { method: 'GET', headers: { accept } }, res, url: new URL(`http://x${p}`), send });
    return out;
  };
  try {
    const a = await call('/raw/t/site/dist/index.html', 'text/html,*/*');
    assert.equal(a.status, 200);
    assert.match(a.body, /<h1>京都&lt;之旅&gt;&#39;s<\/h1>/, '空白页里的 {{name}} 换成转义过的项目名（单引号也转，模板脚本里放在单引号字符串里不坏）');
    assert.match(a.body, /catbox-events/, '空白页带上文件有了就换真页面的脚本');
    assert.equal(a.headers['X-Catbox-Missing'], '1');
    if (linked) { const v = await call('/raw/v/site/index.html', 'text/html'); assert.equal(v.status, 404); assert.doesNotMatch(v.body, /模板外面的东西/, '空白页是指到模板外面的软链：不给'); }
    const b = await call('/raw/u/site/index.html', 'text/html');
    assert.equal(b.status, 404);
    assert.match(b.body, /页面还没生成/);
    assert.match(b.body, /site\/index\.html/);
    const c = await call('/raw/t/site/dist/index.html', '*/*');
    assert.equal(c.status, 404);
    assert.match(c.body, /没有这个文件/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
