// 深浅色主题统一守卫：外壳给右栏和弹窗 iframe 带 ?tone=dark|light；模板页在 <head> 样式前同步引入 platform/web/tone.js（单文件页在 <head> 样式前同步内联），统一写 data-mode 与 color-scheme，刷新首帧不闪白
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';
import { until } from './_shell.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const root = path.resolve(plat, '..');
const hasGit = existsSync(path.join(root, '.git'));
const hasTemplates = existsSync(path.join(root, 'templates', 'media'));
const read = f => readFileSync(path.join(root, f), 'utf8');

// 不跟深浅色走的页：直播上屏的画面（透明底叠在 OBS 里，写了 color-scheme 底会变成不透明的）、应用里看不见的收音页、后台量性能的页、发到外站的页面
const FIXED = new Set(['templates/media/media/web/wall.html', 'templates/media/media/app/mic.html', 'templates/vibecut/engine/tools/preview-bench/page.html']);
// 模板静态页和单文件自包含页
const INLINE_PAGES = new Set([
  'templates/life/health/scripts/page.html',
  'templates/life/health/empty.html',
  'templates/trip-planner/empty.html',
]);

const browser = await openBrowser();
after(() => browser?.close());

test('模板页面都在 <head> 样式前同步初始化主题，统一用 data-mode（不另造 data-tone / data-theme）', { skip: !hasGit ? '不是 Git 仓库' : !hasTemplates ? '独立导出的 platform 仓库不含 templates/' : false }, () => {
  const files = execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', 'templates'], { encoding: 'utf8' })
    .split('\0')
    .filter(f => /\.(html|css|js|mjs)$/.test(f) && !/\/(test|dist|vendor|node_modules)\//.test(f) && !/\btest\.mjs$/.test(f) && existsSync(path.join(root, f)));
  assert.ok(files.length > 0, '应该扫到模板页面与样式');

  const bad = [];
  for (const f of files) {
    const text = read(f);
    if (/(?::root|\bhtml|\bbody)(?:\.[\w-]+|:not\(|\[[^\]]*\])*\[data-(?:tone|theme)\s*=/.test(text)) bad.push(`${f}：根上的深浅色请统一用 [data-mode=...]，不要另造 data-tone / data-theme`);
    // 脚本里自己写根上的深浅色、自己接外壳的消息：都归 tone.js
    if (/\.m?js$/.test(f)) { if (!f.endsWith('/tone.js') && /documentElement\.dataset\.(?:tone|theme|mode)\s*=[^=]|catbox === 'tone'/.test(text)) bad.push(`${f}：深浅色交给 tone.js，要跟着做事的听 catboxtone 事件`); continue; }
    if (!f.endsWith('.html') || FIXED.has(f)) continue;
    const head = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(text)?.[1] || '';
    if (!head) continue;
    const firstStyle = head.search(/<link\b[^>]*rel=["']stylesheet["']|<style\b/i);
    if (INLINE_PAGES.has(f)) {
      const m = /<script\b(?![^>]*(?:\bdefer\b|\basync\b|\btype=["']module["']))[^>]*>([\s\S]*?)<\/script>/i.exec(head);
      if (!m || !/dataset\.mode/.test(m[1]) || !/colorScheme/.test(m[1])) bad.push(`${f}：<head> 缺少同步写入 data-mode 和 colorScheme 的内联脚本`);
      else if (firstStyle >= 0 && m.index > firstStyle) bad.push(`${f}：主题初始化脚本必须放在 <style> 之前`);
    } else {
      const m = /<script\b(?![^>]*(?:\bdefer\b|\basync\b|\btype=["']module["']))[^>]*\bsrc=["'][^"']*tone\.js["'][^>]*>/i.exec(head);
      if (!m) bad.push(`${f}：<head> 缺少同步引入的 tone.js`);
      else if (firstStyle >= 0 && m.index > firstStyle) bad.push(`${f}：tone.js 必须放在样式表之前`);
    }
  }
  assert.deepEqual(bad, []);
});

test('深色皮肤 + 系统浅色时，外壳给右栏带 ?tone=dark，刷新跨端口页与 /svc/ 反代页首帧都不闪白', { skip: !browser && '没装 Playwright' }, async () => {
  const toneJs = readFileSync(path.join(plat, 'web', 'tone.js'), 'utf8');
  // 模拟一个默认浅色、仅靠 :root[data-mode="dark"] 变深的模板服务（含引 tone.js 的页和没引 tone.js 的页）
  const tplSrv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/tone.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      return res.end(toneJs);
    }
    const useToneJs = u.pathname !== '/raw-svc';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(`<!doctype html>
<html><head><meta charset="utf-8">
${useToneJs ? '<script src="/tone.js"></script>' : ''}
<style>
  :root { --paper: #ffffff; color-scheme: light; }
  :root[data-mode="dark"] { --paper: #16171c; color-scheme: dark; }
  html, body { margin: 0; height: 100%; background: var(--paper); }
</style>
<script>
  // 在 <body> 还没解析时就记下首帧计算背景色与 data-mode
  window.__firstMode = document.documentElement.dataset.mode || '';
  window.__firstScheme = document.documentElement.style.colorScheme || '';
  window.__firstBg = getComputedStyle(document.documentElement).backgroundColor;
</script>
</head><body><main>ok</main></body></html>`);
  });
  await new Promise(r => tplSrv.listen(0, '127.0.0.1', r));
  const tplPort = tplSrv.address().port;

  const top = await mkdtemp(path.join(tmpdir(), 'catbox-toneone-'));
  const home = path.join(top, 'home');
  const templatesDir = path.join(top, 'templates');
  const chatDir = path.join(top, 'demo');
  await mkdir(path.join(templatesDir, 'demo-tpl'), { recursive: true });
  await mkdir(path.join(chatDir, '.catbox'), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(templatesDir, 'demo-tpl', 'template.json'), JSON.stringify({
    name: '演示模板',
    tabs: [
      { id: 'with-tone', name: '统计', url: `http://127.0.0.1:${tplPort}/stats` },
      { id: 'svc-raw', name: '反代页', url: `/svc/${tplPort}/raw-svc` },
    ],
    services: [{ name: '测试服务', port: tplPort }],
  }));
  await writeFile(path.join(chatDir, '.catbox', 'chat.json'), JSON.stringify({
    id: 'demo',
    name: '演示',
    template: 'demo-tpl',
  }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'demo', name: '演示', dir: chatDir }]));
  await writeFile(path.join(home, 'theme.json'), JSON.stringify({ mode: 'dark', lang: 'zh' }));

  const box = createCatbox({ home, selfDir: plat, templatesDir, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const setTheme = j => fetch(`${base}/api/theme`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(j) });

  // 系统浅色、CatBox 强制深色：最容易闪白的冲突组合
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 760 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  try {
    await page.goto(`${base}/`);
    await page.waitForSelector('.node[data-id="demo"] .name');
    await page.click('.node[data-id="demo"] .name');
    await until(async () => await page.evaluate(port => {
      const f = document.querySelector('#views > iframe:not([data-off])');
      return !!f && f.src.includes(`127.0.0.1:${port}/stats`) && !f.hasAttribute('data-loading');
    }, tplPort), '跨端口模板页载入完成');

    const src1 = await page.$eval('#views > iframe:not([data-off])', f => f.src);
    assert.equal(new URL(src1).searchParams.get('tone'), 'dark', '外壳必须给右栏 URL 注入 ?tone=dark');

    // 直接看跨端口 iframe 首帧结果（通过 Playwright frame API 跨域也能读）
    const statsFrame = page.frames().find(f => f.url().includes(`127.0.0.1:${tplPort}/stats`));
    assert.ok(statsFrame, '找到跨端口 iframe');
    const first1 = await statsFrame.evaluate(() => ({ mode: window.__firstMode, scheme: window.__firstScheme, bg: window.__firstBg }));
    assert.deepEqual(first1, { mode: 'dark', scheme: 'dark', bg: 'rgb(22, 23, 28)' }, '跨端口页首帧即深色，绝不闪白');

    // 点右上角刷新，刷新后仍首帧深色
    await page.click('#desk-refresh');
    await until(async () => await page.evaluate(() => {
      const b = document.getElementById('desk-refresh');
      const f = document.querySelector('#views > iframe:not([data-off])');
      return !b.hasAttribute('aria-busy') && f && !f.hasAttribute('data-loading');
    }), '刷新完成');
    const statsFrame2 = page.frames().find(f => f.url().includes(`127.0.0.1:${tplPort}/stats`));
    const first2 = await statsFrame2.evaluate(() => ({ mode: window.__firstMode, scheme: window.__firstScheme, bg: window.__firstBg }));
    assert.deepEqual(first2, { mode: 'dark', scheme: 'dark', bg: 'rgb(22, 23, 28)' }, '刷新后首帧依然深色');

    // 切到 /svc/ 反代页（页面本身没引 tone.js，全靠 svc-proxy.mjs shim 首帧兜底）
    await page.click('#tabs button:has-text("反代页")');
    await until(async () => await page.evaluate(port => {
      const f = document.querySelector('#views > iframe:not([data-off])');
      return !!f && f.src.includes(`/svc/${port}/raw-svc`) && !f.hasAttribute('data-loading');
    }, tplPort), '反代页载入完成');
    const svcFirst = await page.evaluate(() => {
      const w = document.querySelector('#views > iframe:not([data-off])').contentWindow;
      return { mode: w.__firstMode, scheme: w.__firstScheme, bg: w.__firstBg };
    });
    assert.deepEqual(svcFirst, { mode: 'dark', scheme: 'dark', bg: 'rgb(22, 23, 28)' }, '/svc/ 反代 shim 首帧即深色');

    // 切换皮肤到浅色后点刷新：URL 参数同步更新为 tone=light，不残留旧的 tone=dark
    await setTheme({ mode: 'light' });
    await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--paper').trim() === '#ffffff');
    await page.click('#desk-refresh');
    await until(async () => await page.evaluate(() => !document.getElementById('desk-refresh').hasAttribute('aria-busy')), '切浅色后刷新完成');
    const srcLight = await page.$eval('#views > iframe:not([data-off])', f => f.src);
    assert.equal(new URL(srcLight, base).searchParams.get('tone'), 'light', '切浅色后刷新 URL 参数更新为 tone=light');
  } finally {
    await ctx.close();
    tplSrv.closeAllConnections?.(); tplSrv.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
