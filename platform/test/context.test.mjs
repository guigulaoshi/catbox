// 「系统 › 上下文」：继承链顺序（全部项目 → 上级 → 本级）、docs/ 列表、文档只许读 docs/ 里面的。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext } from '../core/context.mjs';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('上下文：按继承顺序列出各级入口与文档，文档不许读出 docs/', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ctx-'));
  const projects = path.join(root, 'projects'), media = path.join(projects, 'media'), video = path.join(media, 'v1');
  for (const d of [projects, media, video]) await mkdir(path.join(d, '.catbox'), { recursive: true });
  await writeFile(path.join(projects, 'AGENTS.md'), '# 共享\n');
  await writeFile(path.join(media, 'AGENTS.md'), '## 规范\n- 标题不超过 20 字\n');
  await mkdir(path.join(media, '.catbox', 'docs', '品牌'), { recursive: true });
  await writeFile(path.join(media, '.catbox', 'docs', '创作档案.md'), '档案');
  await writeFile(path.join(media, '.catbox', 'docs', '品牌', '封面.md'), '封面');
  await writeFile(path.join(media, '.catbox', 'docs', '图.png'), 'x');
  await writeFile(path.join(media, '.catbox', 'secret.md'), '不该读到');
  const nodes = [{ id: 'media', name: '自媒体', dir: media }, { id: 'media.v1', name: '视频一', dir: video, parent: 'media' }];
  const tree = { trail: async id => { const out = []; for (let n = nodes.find(x => x.id === id); n; n = nodes.find(x => x.id === n.parent)) out.unshift(n); return out; } };
  const c = createContext({ tree, chatsDir: projects });
  try {
    const lv = await c.levels('media.v1');
    assert.deepEqual(lv.map(l => l.name), ['全部对话', '自媒体', '视频一']);
    assert.deepEqual(lv.map(l => l.own), [false, false, true]);
    assert.equal(lv[2].exists, false);
    assert.match(lv[1].text, /标题不超过 20 字/);
    assert.deepEqual(lv[1].docs.map(d => d.rel), ['创作档案.md', path.join('品牌', '封面.md')]);
    assert.equal((await c.doc('media.v1', 1, '品牌/封面.md')).text, '封面');
    await assert.rejects(c.doc('media.v1', 1, '../secret.md'), /没有这份文档/);
    await assert.rejects(c.doc('media.v1', 1, '图.png'), /没有这份文档/);
    await assert.rejects(c.levels('nope'), /没有这个对话/);
  } finally { c.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('文档渲染：按 GitHub 的 Markdown 来（列表里缩进的代码块、任务列表、分割线），原始 HTML 照字面，相对图片走 /raw', async () => {
  const { md } = await import('../tabs/context/md.js');
  const html = md('- 改行程：\n\n   ```bash\n   node build.mjs\n   ```\n- [x] 完成\n\n---\n<script>x</script>\n\n![图](pic.png)', s => `/raw/p/${s}`);
  assert.match(html, /<li>[\s\S]*<pre><code class="language-bash">node build\.mjs/);
  assert.doesNotMatch(html, /```/);
  assert.match(html, /type="checkbox"/);
  assert.match(html, /<hr>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /src="\/raw\/p\/pic\.png"/);
  // 网址里夹 Tab、换行的 javascript:（浏览器会去掉它们）也拦下
  for (const bad of ['[a](<java\tscript:alert(1)>)', '[a](<jav\nascript:alert(1)>)', '[a](<\u0001javascript:alert(1)>)', '![a](<java\tscript:alert(1)>)']) {
    assert.doesNotMatch(md(bad), /href=|src=/, bad);
  }
  assert.match(md('[a](<docs/a b.md>)'), /href="docs\/a b\.md"/, '路径里的空格照留');

  // github 模式：只放行 README 里的 Logo 标题和深浅色 <picture>，其他原始 HTML 一律照字面转义
  const gh = md(
    '<h1><img src="docs/images/logo.png" width="48" align="center" alt=""> 猫窝 CatBox</h1>\n\n'
    + '<picture>\n  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.png">\n  <img alt="图" src="docs/images/hero.png">\n</picture>\n\n'
    + '<script>alert(1)</script>\n\n<div onclick="x()">no</div>',
    s => `/api/about/asset?id=catbox&path=${encodeURIComponent(s)}`,
    { github: true },
  );
  assert.match(gh, /<h1 class="gh-title"><img class="gh-logo" src="\/api\/about\/asset\?id=catbox&amp;path=docs%2Fimages%2Flogo\.png"/);
  assert.match(gh, /<figure class="gh-pic"><img class="gh-shot" src="\/api\/about\/asset\?id=catbox&amp;path=docs%2Fimages%2Fhero\.png" data-light="[^"]*hero\.png" data-dark="[^"]*hero-dark\.png" alt="图"/);
  assert.match(gh, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(gh, /&lt;div onclick=&quot;x\(\)&quot;&gt;no&lt;\/div&gt;/);
});

test('简介展示 GitHub 同款 README：猫窝与带 oss/root 或根目录 README 的模板渲染配图与中英切换，安全拦截越界图片', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-about-gh-'));
  const home = path.join(top, 'runtime'), chats = path.join(top, 'chats'), tpls = path.join(top, 'templates');
  const mediaTpl = path.join(tpls, 'media'), tripTpl = path.join(tpls, 'trip-planner'), plainTpl = path.join(tpls, 'plain');
  const mediaChat = path.join(chats, 'media'), tripChat = path.join(chats, 'trip'), plainChat = path.join(chats, 'plain'), nest = path.join(chats, '猫窝');
  for (const d of [
    home,
    path.join(mediaTpl, 'oss', 'root', 'docs', 'images'),
    path.join(tripTpl, 'docs', 'images'),
    plainTpl,
    path.join(mediaChat, '.catbox'),
    path.join(tripChat, '.catbox'),
    path.join(plainChat, '.catbox'),
    path.join(nest, '.catbox'),
  ]) await mkdir(d, { recursive: true });

  // 猫窝的 README：源码里在 platform/oss/root/，导出的仓库里在仓库根目录（bundleDir）；这里在仓库根目录放一份，两种都测得到
  await mkdir(path.join(top, 'docs', 'images'), { recursive: true });
  await writeFile(path.join(top, 'README.zh.md'), '<h1><img src="docs/images/logo.png" width="48" align="center" alt=""> 猫窝 CatBox</h1>\n\n<picture>\n  <source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.png">\n  <img alt="首页截图" src="docs/images/home.png">\n</picture>\n');
  for (const f of ['logo.png', 'home.png', 'home-dark.png']) await writeFile(path.join(top, 'docs', 'images', f), PNG_1X1);
  await writeFile(path.join(mediaTpl, 'template.json'), JSON.stringify({ name: '自媒体', description: '自媒体工作室', tabs: [] }));
  await writeFile(path.join(mediaTpl, 'oss', 'root', 'README.zh.md'), '<h1><img src="templates/media/icon.svg" width="48" align="center" alt=""> CupCat 自媒体</h1>\n\n<picture>\n  <source media="(prefers-color-scheme: dark)" srcset="docs/images/shot-dark.png">\n  <img alt="剪辑截图" src="docs/images/shot.png">\n</picture>\n\n[安装说明](INSTALL.zh.md) · [English](README.md#get-started)\n');
  await writeFile(path.join(mediaTpl, 'oss', 'root', 'README.md'), '<h1><img src="docs/images/logo.png" width="48" align="center" alt=""> CupCat</h1>\n\n**English intro**\n\n[简体中文](README.zh.md)\n\n'
    + 'First part.\n\n'.repeat(50) + '## Get started\n\n' + 'Last part.\n\n'.repeat(50));
  await writeFile(path.join(mediaTpl, 'oss', 'root', 'INSTALL.zh.md'), '# 安装\n');
  // 图标只放一份（模板的 icon.svg）：README 照导出后的仓库写路径，在源码里看时按 oss.json 换回来
  await writeFile(path.join(mediaTpl, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#c63"/></svg>');
  await writeFile(path.join(mediaTpl, 'oss.json'), JSON.stringify({ repo: 'cupcat', include: [{ from: 'templates/media/oss/root', to: '.' }, { from: 'templates/media', to: 'templates/media' }] }));
  await writeFile(path.join(mediaTpl, 'oss', 'root', 'docs', 'images', 'shot.png'), PNG_1X1);
  await writeFile(path.join(mediaTpl, 'oss', 'root', 'docs', 'images', 'shot-dark.png'), PNG_1X1);

  await writeFile(path.join(tripTpl, 'template.json'), JSON.stringify({ name: '旅游', description: '行程规划', tabs: [] }));
  await writeFile(path.join(tripTpl, 'README.zh.md'), '<h1><img src="docs/images/logo.png" width="48" align="center" alt=""> 旅游猫 TravelCat</h1>\n\n<picture>\n  <source media="(prefers-color-scheme: dark)" srcset="docs/images/phones-dark.png">\n  <img alt="行程截图" src="docs/images/phones.png">\n</picture>\n\n\n[跳到用法](#使用方法) · [写信](mailto:someone@example.com)\n\n' + '段落\n\n'.repeat(80) + '## 使用方法\n\n照着做\n\n' + '后文\n\n'.repeat(80));
  await writeFile(path.join(tripTpl, 'docs', 'images', 'logo.png'), PNG_1X1);
  await writeFile(path.join(tripTpl, 'docs', 'images', 'phones.png'), PNG_1X1);
  await writeFile(path.join(tripTpl, 'docs', 'images', 'phones-dark.png'), PNG_1X1);

  await writeFile(path.join(plainTpl, 'template.json'), JSON.stringify({ name: '普通', description: '无 README 模板', tabs: [] }));

  await writeFile(path.join(mediaChat, '.catbox', 'chat.json'), JSON.stringify({ id: 'media', name: '自媒体', template: 'media' }));
  await writeFile(path.join(tripChat, '.catbox', 'chat.json'), JSON.stringify({ id: 'trip', name: '京都行', template: 'trip-planner' }));
  await writeFile(path.join(plainChat, '.catbox', 'chat.json'), JSON.stringify({ id: 'plain', name: '日常', template: 'plain' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([
    { id: 'media', dir: mediaChat },
    { id: 'trip', dir: tripChat },
    { id: 'plain', dir: plainChat },
  ]));

  const box = createCatbox({ home, selfDir: plat, bundleDir: top, chatsDir: chats, catboxDir: nest, templatesDir: tpls, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
  try {
    // 资产接口校验：只放行图片且不可越界
    assert.equal((await fetch(`${base}/api/about/asset?id=media&path=docs/images/shot.png`)).status, 200);
    assert.equal((await fetch(`${base}/api/about/asset?id=media&path=../template.json`)).status, 404);
    assert.equal((await fetch(`${base}/api/about/asset?id=media&path=README.zh.md`)).status, 404);
    assert.equal((await fetch(`${base}/api/about/asset?id=media&path=templates/media/icon.svg`)).status, 200, '标题图标照导出路径写，按 oss.json 换回模板的 icon.svg');
    assert.equal((await fetch(`${base}/api/about/asset?id=media&path=templates/media/template.json`)).status, 404, '换回来也只放行图片');
    // 按导出仓库名取图（发布页预览各仓库 README）：同样只放行图片、不越界，图标按 oss.json 换回源码位置
    assert.equal((await fetch(`${base}/api/about/asset?repo=cupcat&path=docs/images/shot.png`)).status, 200);
    assert.equal((await fetch(`${base}/api/about/asset?repo=cupcat&path=templates/media/icon.svg`)).status, 200);
    assert.equal((await fetch(`${base}/api/about/asset?repo=cupcat&path=../template.json`)).status, 404);
    assert.equal((await fetch(`${base}/api/about/asset?repo=cupcat&path=templates/media/template.json`)).status, 404);
    assert.equal((await fetch(`${base}/api/about/asset?repo=nope&path=docs/images/shot.png`)).status, 404);
    // oss.json 写坏了：当没有这份图片，不报错
    await writeFile(path.join(tripTpl, 'oss.json'), '{ 写坏了');
    assert.equal((await fetch(`${base}/api/about/asset?id=trip&path=docs/images/none.png`)).status, 404, 'oss.json 读不懂也只回没有这份图片');
    await rm(path.join(tripTpl, 'oss.json'));

    // 猫窝自带 oss/root/README.zh.md：渲染 GitHub 同款标题与配图
    await page.addInitScript(() => {
      window.__popups = [];
      window.open = u => { window.__popups.push({ open: u }); };
    });
    await page.goto(`${base}/raw/catbox/tabs/context/index.html?id=catbox&lang=zh`);
    await page.waitForSelector('#readme .gh-title', { timeout: 5000 });
    assert.equal(await page.isVisible('#head'), false, '有 README 时隐藏精简模板头');
    assert.match(await page.textContent('#readme .gh-title'), /猫窝 CatBox/);
    // 配图是标题出来后才下的：等它们下完再看，下不来（坏图）就超时
    const catboxImgsOk = await page.waitForFunction(() => { const imgs = [...document.querySelectorAll('#readme img')]; return imgs.length >= 2 && imgs.every(i => i.complete && i.naturalWidth > 0); }, null, { timeout: 5000 }).then(() => true, () => false);
    assert.equal(catboxImgsOk, true, '猫窝 README 配图全部加载成功');
    assert.match(await page.textContent('#tabs'), /设置、待办、任务、Token、开发、文档/, '猫窝简介的页面卡片列出「设置」');

    // 自媒体（oss/root/README.zh.md）：深色皮肤切换配图、点 English 切英文、点相对链接弹文件预览
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(`${base}/raw/catbox/tabs/context/index.html?id=media&lang=zh`);
    await page.waitForSelector('#readme img.gh-shot', { timeout: 5000 });
    const darkSrc = await page.getAttribute('#readme img.gh-shot', 'src');
    assert.match(darkSrc || '', /shot-dark\.png/, '深色模式自动切换到 dark 配图');

    await page.click('#readme a:has-text("安装说明")');
    const opened = await page.evaluate(() => window.__popups.at(-1)?.open || '');
    assert.match(opened, /tabs\/file\/index\.html\?path=.*INSTALL\.zh\.md/);

    await page.click('#readme a:has-text("English")');
    await page.waitForFunction(() => /English intro/.test(document.querySelector('#readme')?.textContent || ''), { timeout: 5000 });
    await page.waitForFunction(() => {
      const top = document.querySelector('#readme #md-get-started')?.getBoundingClientRect().top;
      return top != null && top >= -2 && top < 200;
    }, null, { timeout: 3000 });

    // 旅游（根目录 README.zh.md）
    await page.goto(`${base}/raw/catbox/tabs/context/index.html?id=trip&lang=zh`);
    await page.waitForSelector('#readme .gh-title', { timeout: 5000 });
    assert.match(await page.textContent('#readme .gh-title'), /旅游猫 TravelCat/);
    // 目录锚点（#使用方法）滚到那个标题；mailto 交给浏览器，不当文件去开
    await page.click('#readme a:has-text("跳到用法")');
    const headTop = await page.waitForFunction(() => { const h = document.getElementById('md-使用方法'); const t = h?.getBoundingClientRect().top; return t != null && t >= -2 && t < 200 ? t : null; }, null, { timeout: 3000 }).then(() => true, () => false);
    assert.equal(headTop, true, '点目录滚到了「使用方法」');
    await page.click('#readme a:has-text("写信")');
    assert.equal(await page.evaluate(() => window.__popups.at(-1)?.open || ''), 'mailto:someone@example.com');

    // 手动编辑 README 并保存：修改内容写回临时模板目录并重新渲染
    await page.click('#readme-edit-btn');
    await page.waitForSelector('#readme-ta', { state: 'visible', timeout: 3000 });
    await page.fill('#readme-ta', '<h1><img src="docs/images/logo.png" width="48" align="center" alt=""> 旅游猫 TravelCat</h1>\n\n手动改过的行程说明。\n');
    await page.click('#readme-save');
    await page.waitForFunction(() => /手动改过的行程说明/.test(document.querySelector('#readme')?.textContent || ''), null, { timeout: 5000 });
    assert.match(await readFile(path.join(tripTpl, 'README.zh.md'), 'utf8'), /手动改过的行程说明/);

    // 无 README 的模板仍显示精简模板头，且普通对话简介页面卡片不列「设置」
    await page.goto(`${base}/raw/catbox/tabs/context/index.html?id=plain&lang=zh`);
    await page.waitForSelector('#head .about-name', { timeout: 5000 });
    assert.equal(await page.isVisible('#readme'), false);
    assert.equal(await page.isVisible('#head'), true);
    const plainTabsText = await page.textContent('#tabs');
    assert.match(plainTabsText, /待办、任务、Token、开发、文档/, '普通对话简介的页面卡片列出实际拥有的系统子页');
    assert.doesNotMatch(plainTabsText, /设置/, '普通对话简介的页面卡片不列只有猫窝才有的「设置」');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('resolveRel：Markdown 里百分比编码的中文和空格相对路径解开再拼，保留 #hash 和 ..', async () => {
  const { resolveRel } = await import('../tabs/context/md.js');
  assert.equal(resolveRel('/a/b/docs', '%E8%AF%B4%E6%98%8E%201.md#sec'), '/a/b/docs/说明 1.md#sec');
  assert.equal(resolveRel('/a/b/docs', '../%E9%85%8D%E5%9B%BE/a%20b.png'), '/a/b/配图/a b.png');
  assert.equal(resolveRel('/a/b', 'bad%ZZ.md'), '/a/b/bad%ZZ.md', '解不开的照原样');
  assert.equal(resolveRel('/a/b', 'file:///tmp/%E6%B5%8B%E8%AF%95.md'), '/tmp/测试.md');
});
