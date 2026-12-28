// 模板页全屏安全区：安卓全屏铺进屏幕挖孔区时，右栏 iframe 里的 env(safe-area-inset-*) 恒为 0，
// 外壳改发 { catbox: 'safe', top, right, bottom, left }，页面写成 --safe-* 让开；不全屏时全是 0，版面跟没发过一样。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { openBrowser } from './_browser.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tplRoot = path.join(repoRoot, 'templates');
const noTemplates = !existsSync(path.join(tplRoot, 'media')) && '独立导出的 platform 仓库不含 templates/';

const browser = noTemplates ? null : await openBrowser();
const ui = { skip: noTemplates || (browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）') };
test.after(() => browser?.close());

// 源码里的页面和脚本（构建产物、第三方库、测试不算）
const tplFiles = () => execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard', '--', 'templates'], { cwd: repoRoot, encoding: 'utf8' }).split('\0')
  .filter(f => /\.(html|css|js|ts|tsx|mjs)$/.test(f) && !/\/(dist|vendor|test|node_modules)\//.test(f) && existsSync(path.join(repoRoot, f)));

// 不在手机 CatBox 的右栏里全屏看的页面
const EXEMPT = {
  'templates/media/media/app/mic.html': '应用里看不见的一页，只收麦克风',
  'templates/media/media/web/mic.html': '开播时电脑上的小窗，接麦克风用',
  'templates/media/media/web/wall.html': '投在直播画面上给观众看的',
  'templates/media/media/web/studio.html': '直播台只在电脑上（template.json 写了 mobile: false）',
  'templates/media/media/web/live.html': '直播台只在电脑上（template.json 写了 mobile: false）',
  'templates/media/media/web/files.html': '「文件」只在电脑剪辑页（/edit）的右栏里',
  'templates/media/media/web/panel.html': '平板当副屏的页，在平板自己的浏览器里打开',
  'templates/media/media/server.mjs': '告诉主播平板打开哪个地址的说明页，在电脑上看',
  'templates/media/media/common/instagram-api.mjs': '哈基杯独立运行时在浏览器里开的贴钥匙页，在猫窝里转去「设置 › 连接」、也不让嵌',
  'templates/media/media/platform/agent/chat.html': '嵌在剪辑页中间那一栏里，顶上是剪辑页自己的条',
  'templates/media/media/platform/term/term.html': '嵌在剪辑页中间那一栏里，顶上是剪辑页自己的条',
  'templates/media/skills/code-publish/': '发到游戏平台上的页面和片段',
  'templates/vibecut/engine/tools/preview-bench/page.html': '命令行测速用的页面',
};
const exempt = f => Object.keys(EXEMPT).some(x => f.startsWith(x));

// 每一页（.html，和脚本里拼出来的整页）连同它引的脚本、样式
function pagesWithParts() {
  const files = tplFiles(), read = f => readFileSync(path.join(repoRoot, f), 'utf8');
  const find = (from, ref) => {
    const clean = ref.replace(/[?#].*$/, ''), near = path.posix.join(path.posix.dirname(from), clean.replace(/^\//, ''));
    for (const ext of ['', '.ts', '.tsx', '.js']) if (files.includes(near + ext)) return near + ext;
    // 服务里另起了网址的：按文件名先在自己的模板里找，再到别的模板里找
    const same = files.filter(f => path.posix.basename(f) === path.posix.basename(clean)), own = from.split('/').slice(0, 2).join('/') + '/';
    // 跨模板的网址（剪辑页的 /lang.js）是自媒体服务发的
    return same.find(f => f.startsWith(own)) || (clean.startsWith('/') ? same.find(f => f.startsWith('templates/media/')) || same[0] : '');
  };
  const gather = (file, text) => {
    const parts = new Map([[file, text]]);
    for (const [f, src] of parts) {
      const refs = f === file ? [...src.matchAll(/<script[^>]*\ssrc="([^"]+)"/g), ...src.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)] : [...src.matchAll(/(?:\bfrom|^\s*import)\s*['"](\.[^'"]+)['"]/gm)];
      for (const [, ref] of refs) { const hit = find(f, ref); if (hit && !parts.has(hit)) parts.set(hit, read(hit)); }
    }
    return [...parts.values()].join('\n');
  };
  const out = [];
  for (const f of files) {
    if (f.endsWith('.html')) out.push({ page: f, text: gather(f, read(f)) });
    if (!f.endsWith('.mjs')) continue;
    // 脚本里拼的整页：写了 viewport 的才是给手机看的；页面里 ${常量} 引的脚本在同一个文件里
    const src = read(f);
    for (const [html] of src.matchAll(/<!doctype html>(?:(?!<!doctype html>)[\s\S])*?<\/html>/gi)) {
      if (!/<meta name="viewport"/.test(html)) continue;
      const consts = [...html.matchAll(/\$\{([A-Z_]+)\}/g)].map(([, name]) => src.match(new RegExp(`^const ${name} = .*$`, 'm'))?.[0] || '');
      out.push({ page: f, text: [gather(f, html), ...consts].join('\n') });
    }
  }
  return out;
}

test('每个模板页都收外壳发的 { catbox: \'safe\' }，样式按 --safe-top 让开', { skip: noTemplates }, () => {
  const pages = pagesWithParts(), bad = [];
  assert.deepEqual(Object.keys(EXEMPT).filter(x => !pages.some(p => p.page.startsWith(x))), [], '白名单里的已经没有了，去掉');
  assert.ok(pages.some(p => p.page.endsWith('/edit-cut.mjs')), '脚本里拼的手机页没查到');
  for (const { page, text } of pages) {
    if (exempt(page)) continue;
    if (!/catbox\s*===\s*['"]safe['"]/.test(text)) bad.push(`${page} 没收外壳发的 { catbox: 'safe' }`);
    if (!/var\(--safe-top/.test(text)) bad.push(`${page} 的样式没用 --safe-top 让开`);
  }
  assert.deepEqual(bad, []);
});

test('模板页的样式不单写 env(safe-area-inset-*)：iframe 里恒为 0，要跟 --safe-* 取大的', { skip: noTemplates }, () => {
  const bad = [];
  for (const f of tplFiles()) readFileSync(path.join(repoRoot, f), 'utf8').split('\n').forEach((line, i) => {
    for (const [, side] of line.matchAll(/env\(safe-area-inset-(\w+)/g)) if (!line.includes(`var(--safe-${side}`)) { bad.push(`${f}:${i + 1}`); break; }
  });
  assert.deepEqual(bad, []);
});

test('模板页不硬编码轮询 4500/api/theme：语言与深浅色由外壳通过 ?lang= 和 postMessage 下发', { skip: noTemplates }, () => {
  const bad = [];
  for (const f of tplFiles()) readFileSync(path.join(repoRoot, f), 'utf8').split('\n').forEach((line, i) => {
    if (/^\s*(\/\/|\*)/.test(line)) return;
    if (/4500\/api\/theme/.test(line)) bad.push(`${f}:${i + 1}`);
  });
  assert.deepEqual(bad, []);
});

test('每个模板页都收外壳换语言发的 { catbox: \'lang\' }，弹浮层的都报给外壳让返回键先关它', { skip: noTemplates }, () => {
  const bad = [];
  for (const { page, text } of pagesWithParts()) {
    if (exempt(page)) continue;
    if (!/catbox\s*(===|\?\.)\s*['"]lang['"]|catbox\s*===\s*['"]lang['"]/.test(text)) bad.push(`${page} 没收 { catbox: 'lang' }`);
    if (/\.showModal\(|showPopover\(|popovertarget=|aria-modal="true"/.test(text) && !/catbox:\s*['"]overlay['"]/.test(text)) bad.push(`${page} 有浮层但没报 { catbox: 'overlay' }`);
  }
  assert.deepEqual(bad, []);
});

// 模板里起网页服务、又由 CatBox 起停或叫醒的那几个文件
const SERVERS = ['templates/kidstudy/server.mjs', 'templates/life/tasks/server.mjs', 'templates/media/media/server.mjs', 'templates/vibecut/src/voice-recorder.mjs', 'templates/wechat/server.mjs'];

test('模板的网页服务都带本套标识（tagResponse），也不许别的网站嵌（frame-ancestors）', { skip: noTemplates }, () => {
  const bad = SERVERS.filter(f => { const s = readFileSync(path.join(repoRoot, f), 'utf8'); return !/tagResponse\(/.test(s) || !/frame-ancestors/.test(s); });
  assert.deepEqual(bad, []);
  // template.json 里声明了服务命令的模板都得在上面
  const missing = tplFiles().length && execFileSync('git', ['ls-files', '-z', '--', 'templates/*/template.json'], { cwd: repoRoot, encoding: 'utf8' }).split('\0').filter(Boolean)
    .filter(f => (JSON.parse(readFileSync(path.join(repoRoot, f), 'utf8')).services || []).some(x => x.command))
    .filter(f => !SERVERS.some(x => x.startsWith(f.replace('template.json', ''))));
  assert.deepEqual(missing, []);
});

// —— 真浏览器 ——
// 在页面里跑：看得见的字、按钮、输入框、图片各在哪（藏着的、在画面外的、被外层裁掉的部分不算）
const visibleBoxes = () => {
  const out = [];
  const add = (r, el, what) => {
    let { left, top, right, bottom } = r;
    const cut = c => { left = Math.max(left, c.left); top = Math.max(top, c.top); right = Math.min(right, c.right); bottom = Math.min(bottom, c.bottom); };
    cut({ left: 0, top: 0, right: innerWidth, bottom: innerHeight });
    for (let p = el; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).overflow !== 'visible') cut(p.getBoundingClientRect());
    if (right - left > 1 && bottom - top > 1) out.push({ what, top, left, right });
  };
  const seen = el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const it = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = it.nextNode(); n; n = it.nextNode()) {
    if (!n.data.trim() || /^(SCRIPT|STYLE)$/.test(n.parentElement.tagName) || !seen(n.parentElement)) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    for (const r of range.getClientRects()) add(r, n.parentElement, n.data.trim().slice(0, 20));
  }
  for (const el of document.querySelectorAll('button, input, select, textarea, img, a[href]')) if (seen(el)) add(el.getBoundingClientRect(), el.parentElement, `<${el.tagName.toLowerCase()} ${el.id || el.className}>`);
  return out;
};
// 整页每个元素的位置（正在转的加载圈不算）
const layout = () => [...document.body.querySelectorAll('*')].filter(el => !el.getAnimations().length && !el.closest('svg')).map(el => {
  const r = el.getBoundingClientRect();
  return `${el.tagName}#${el.id}.${el.getAttribute('class') || ''} ${[r.left, r.top, r.width, r.height].map(v => Math.round(v * 10) / 10).join(' ')}`;
});
const NONE = { top: 0, right: 0, bottom: 0, left: 0 };
const send = async (page, safe) => {
  await page.evaluate(s => window.postMessage({ catbox: 'safe', ...s }, '*'), safe);
  await page.waitForFunction(s => Object.entries(s).every(([k, v]) => document.documentElement.style.getPropertyValue(`--safe-${k}`) === `${v}px`), safe);
};
const listen = server => new Promise(r => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`)));
const shut = server => new Promise(r => { server.close(r); server.closeAllConnections?.(); });
const load = rel => import(pathToFileURL(path.join(tplRoot, rel)));

async function check(url, ready, { stuck, exit = false, afterReady } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce', userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile' });
  try {
    await ctx.route(u => u.hostname !== '127.0.0.1', r => r.abort());
    const page = await ctx.newPage();
    await page.goto(url);
    await page.waitForSelector(ready);
    if (afterReady) await afterReady(page);
    await page.evaluate(() => document.fonts.ready);
    const before = await page.evaluate(layout);

    await send(page, { top: 42, right: 0, bottom: 20, left: 0, ...(exit ? { exit: 48 } : {}) });
    const boxes = await page.evaluate(visibleBoxes);
    assert.ok(boxes.length > 2, `${url} 没有看得见的内容`);
    assert.deepEqual(boxes.filter(b => b.top < 42), [], `${url} 竖屏：有内容压在顶上的挖孔区里`);
    if (exit) {
      assert.deepEqual(boxes.filter(b => b.top < 42 + 44 && b.right > 390 - 48 + 0.5), [], `${url} 竖屏：右上角有内容压在全屏退出钮区域里`);
    }
    if (stuck) {
      // 滚下去以后吸顶的条停在挖孔区下面，上面那一条盖着底色
      await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
      assert.ok(await page.evaluate(() => window.scrollY) > 100, `${url} 滚不动，查不了吸顶`);
      assert.equal(await page.evaluate(s => Math.round(document.querySelector(s).getBoundingClientRect().top), stuck), 42, `${url} 吸顶的条没停在挖孔区下面`);
      assert.equal(await page.evaluate(() => getComputedStyle(document.body, '::before').height), '42px', `${url} 挖孔区那一条没盖上底色`);
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    }

    await send(page, exit ? { ...NONE, exit: 0 } : NONE);
    assert.deepEqual(await page.evaluate(layout), before, `${url} 发全 0 后版面跟没发时不一样`);

    await page.setViewportSize({ width: 844, height: 390 });
    await send(page, { top: 0, right: 42, bottom: 0, left: 42 });
    const wide = await page.evaluate(visibleBoxes);
    assert.ok(wide.length > 2, `${url} 横屏没有看得见的内容`);
    assert.deepEqual(wide.filter(b => b.left < 42), [], `${url} 横屏：有内容压在左边的挖孔区里`);
    assert.deepEqual(wide.filter(b => b.right > 844 - 42 + 0.5), [], `${url} 横屏：有内容压在右边的挖孔区里`);
  } finally { await ctx.close(); }
}

test('小孩大学习、生活、微信：竖屏让开顶上，横屏让开两边，全 0 时版面不变', ui, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'safe-area-')), closers = [];
  try {
    const sub = async name => { const d = path.join(dir, name); await mkdir(d, { recursive: true }); return d; };
    const [{ createKidStudyServer }, { createSecretaryServer }, { createWechatServer }] = await Promise.all([load('kidstudy/server.mjs'), load('life/tasks/server.mjs'), load('wechat/server.mjs')]);
    const kid = createKidStudyServer({ dataDir: await sub('kid'), port: 0, host: '127.0.0.1' });
    const { port } = await kid.start();
    closers.push(() => kid.stop());
    const life = createSecretaryServer({ projectDir: await sub('life'), catboxUrl: 'http://127.0.0.1:9' }), wx = createWechatServer({ defaultDir: await sub('wx'), watchMs: 50 });
    closers.push(() => shut(life), () => shut(wx));
    const [lifeBase, wxBase] = await Promise.all([listen(life), listen(wx)]);
    // 微信横屏默认居中一条、碰不到两边：开铺满再量
    assert.equal((await fetch(`${wxBase}/api/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ wideMode: true }) })).status, 200);
    await Promise.all([
      check(`http://127.0.0.1:${port}/?lang=zh`, '.cal-cell', { exit: true }),
      check(`${lifeBase}/?lang=zh`, '#board:not(:has(.cb-loading))', { exit: true }),
      check(`${wxBase}/?lang=zh`, '.chat-item'),
    ]);
  } finally {
    await Promise.all(closers.map(f => f()));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('行程、健康、手机剪辑预览、手机录音、资料、数据：竖屏让开顶上，横屏让开两边，全 0 时版面不变', ui, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'safe-area-'));
  const media = path.join(tplRoot, 'media/media'), site = path.join(dir, '.catbox/tabs/itinerary');
  const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
  let server;
  try {
    const { createEditCut } = await load('media/media/edit/edit-cut.mjs');
    const cut = createEditCut({ vibecutFor: async () => null, dirFor: async () => ({ dir, records: async () => [] }), sendFile: () => {} });
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://x'), p = url.pathname;
      const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (p === '/edit/cut/film' || p === '/edit/cut/recorder') return cut.handle({ req, res, url, send: json, body: async () => ({}) });
      if (p === '/edit/materials/data') return json(200, { id: 'p:x', scripts: [{ path: 'a.md', name: 'very-long-document-title-for-exit-button-check.md', kind: 'doc', size: 1, at: 1 }], links: [{ name: '网页', where: 'https://a.example', url: 'https://a.example', kind: 'web' }], docs: [], images: [] });
      if (p === '/edit/materials/doc') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end(Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 段正文内容`).join('\n\n')); }
      if (p === '/health-gen') {
        const html = (await readFile(path.join(tplRoot, 'life/health/scripts/page.html'), 'utf8'))
          .replace('/*__DATA__*/null', JSON.stringify({ 2026: { '2026-04-01': ['push'] }, 2025: { '2025-12-01': ['pull'] } }))
          .replace('/*__BUILT__*/null', JSON.stringify('2026-04-01'));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      const file = p.startsWith('/trip/') ? path.join(site, p.slice(6) || 'index.html') : p === '/health' ? path.join(tplRoot, 'life/health/empty.html')
        : p.startsWith('/edit/cut/web/') ? path.join(media, 'cut', path.basename(p)) : path.join(media, 'web', path.basename(p));
      const body = TYPES[path.extname(file)] && await readFile(file).catch(() => null);
      if (!body) return json(404, {});
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] });
      res.end(body);
    });
    await copyFile(path.join(tplRoot, 'trip-planner/example/trip.json'), path.join(dir, 'trip.json'));
    const [base] = await Promise.all([listen(server), promisify(execFile)(process.execPath, [path.join(tplRoot, 'trip-planner/scripts/build.mjs'), dir], { env: { ...process.env, CATBOX_API: 'http://127.0.0.1:9' } })]);
    await Promise.all([
      check(`${base}/trip/?lang=zh`, '.tab-nav', { stuck: '.tab-nav', exit: true }),
      check(`${base}/health?lang=zh`, '#t'),
      check(`${base}/health-gen?lang=zh`, 'header .seg button', { exit: true }),
      check(`${base}/edit/cut/film?id=x&phone=1`, '#cards'),
      check(`${base}/edit/cut/recorder?id=x&phone=1&lang=zh`, '#deck'),
      check(`${base}/materials.html?id=x&lang=zh`, '.mat-docrow'),
      check(`${base}/materials.html?id=x&lang=zh`, '.mat-docrow', {
        stuck: '.mat-bar',
        exit: true,
        afterReady: async page => { await page.click('.mat-docrow'); await page.waitForSelector('#reader:not([hidden]) .mat-doc p'); },
      }),
      check(`${base}/accounts.html?lang=zh`, '#acctabs button'),
    ]);
  } finally {
    if (server) await shut(server);
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('平台自己直接铺的页面（写稿、等服务、缺工具）全屏时也让开挖孔区，且不单写 env(safe-area-inset-*)', () => {
  for (const [js, css] of [['write/write.js', 'write/write.css'], ['wait/wait.js', 'wait/index.html'], ['need/need.js', 'need/index.html']]) {
    const read = f => readFileSync(path.join(repoRoot, 'platform', 'tabs', f), 'utf8');
    assert.match(read(js), /catbox !== 'safe'/, js);
    assert.match(read(css), /var\(--safe-top, 0px\)/, css);
  }
  const tabFiles = execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard', '--', 'platform/tabs'], { cwd: repoRoot, encoding: 'utf8' }).split('\0')
    .filter(f => /\.(html|css|js|mjs)$/.test(f) && existsSync(path.join(repoRoot, f)));
  const bad = [];
  for (const f of tabFiles) readFileSync(path.join(repoRoot, f), 'utf8').split('\n').forEach((line, i) => {
    for (const [, side] of line.matchAll(/env\(safe-area-inset-(\w+)/g)) if (!line.includes(`var(--safe-${side}`)) { bad.push(`${f}:${i + 1}`); break; }
  });
  assert.deepEqual(bad, []);
});
