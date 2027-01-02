// 无障碍与减弱动效回归测试：
// 1. prefers-reduced-motion: reduce 下左栏在忙节点（含未选中与选中）停止流光动画并保留静态运行指示；
// 2. .cb-loading 与全仓无限循环动画在 prefers-reduced-motion: reduce 下停止动效；
// 3. 纯键盘 :focus-visible 焦点环不被 outline: none/0 抹除；
// 4. shell.html #homecaret（及 #fold）具备初始 aria-label 且中英文翻译生效。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repo = path.dirname(plat);
const read = rel => readFileSync(path.join(repo, rel), 'utf8');

const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

test('静态守护：#homecaret 与 #fold 初始有 aria-label，加载圈与关键动画有 reduced-motion 降级', () => {
  const html = read('platform/web/shell.html');
  assert.match(html, /<button id="homecaret"[^>]*aria-label="收起下级"/, '#homecaret 应有初始 aria-label');
  assert.match(html, /<button id="fold"[^>]*aria-label="收起左边两栏"/, '#fold 应有初始 aria-label');

  const i18n = read('platform/web/i18n.js');
  assert.match(i18n, /'收起下级':\s*'Collapse'/);
  assert.match(i18n, /'展开下级':\s*'Expand'/);

  const loadingCss = read('platform/web/loading.css');
  assert.match(loadingCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*\.cb-loading::before[\s\S]*animation:\s*none/);

  const chatCss = read('platform/lib/agent/chat.css');
  assert.doesNotMatch(chatCss, /\.say \.tbtn:focus-visible[^}]*outline:\s*(none|0)/);
  assert.doesNotMatch(chatCss, /\.say \.pick:focus-visible[^}]*outline:\s*(none|0)/);
  assert.doesNotMatch(chatCss, /\.menu \.item:focus-visible[^}]*outline:\s*(none|0)/);
  assert.match(chatCss, /\.syncbar::after\s*\{[^}]*animation:\s*none/);
  assert.match(chatCss, /\.say \.tbtn\.mic\[data-rec="1"\][^}]*animation:\s*none/);
  assert.match(chatCss, /\.say \.sendbtn\.stop\.stopping[^}]*animation:\s*none/);

  const shellCss = read('platform/web/shell.css');
  assert.doesNotMatch(shellCss, /\.ask \.tplopt:focus-visible[^}]*outline:\s*(none|0)/);
  assert.match(shellCss, /\.leftsearch input:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--honey\)/);

  for (const rel of [
    'platform/app/screen-overlay.mjs',
    'platform/web/pair.html',
    'templates/life/tasks/web/style.css',
    'templates/wechat/web/styles.css',
    'templates/trip-planner/app/src/styles.css',
    'templates/media/media/web/studio.css',
    'templates/media/media/web/settings.css',
    'templates/media/media/web/wall.css',
  ]) {
    const template = /^templates\/([^/]+)\//.exec(rel)?.[1];
    if (template && !existsSync(path.join(repo, 'templates', template, 'template.json'))) continue;
    assert.match(read(rel), /@media\s*\(prefers-reduced-motion:\s*reduce\)/, `${rel} 应包含 prefers-reduced-motion: reduce 降级`);
  }
});

test('真实渲染：reduced-motion 停流光留静态指示、.cb-loading 停转、键盘焦点环可见、#homecaret 中英 aria-label', { skip }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-a11y-'));
  const home = path.join(top, 'home'), a = path.join(top, 'a');
  const chat = async (dir, j) => {
    await mkdir(path.join(dir, '.catbox'), { recursive: true });
    await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify(j));
  };
  await chat(a, { id: 'a', name: '甲' });
  await chat(path.join(a, 'b'), { id: 'b', name: '乙' });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'a', dir: a }]));
  const box = createCatbox({
    home,
    selfDir: plat,
    catboxDir: path.join(top, 'nest'),
    templatesDir: path.join(top, 'templates'),
    agentOptions: { models: async () => ({}) },
  });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  try {
    await page.goto(`${base}/?lang=zh`);
    await page.waitForSelector('.node[data-id="a.b"]');
    await page.click('.node[data-id="a.b"] .name');
    await page.waitForSelector('.node[data-id="a.b"][aria-current="true"]');

    // 1. #homecaret 初始中文 aria-label
    const zhLabel = await page.$eval('#homecaret', el => el.getAttribute('aria-label'));
    assert.equal(zhLabel, '收起下级');

    // 2. prefers-reduced-motion: reduce 下左栏在忙节点（未选中与选中）停止流光且有静态指示
    const idle = await page.evaluate(() => Object.fromEntries([['home', '.home'], ['unselected', '.node[data-id="a"]'], ['selected', '.node[data-id="a.b"]']].map(([k, sel]) => [k, getComputedStyle(document.querySelector(sel)).backgroundColor])));
    for (const sel of ['.home', '.node[data-id="a"]', '.node[data-id="a.b"]']) {
      await page.$eval(sel, el => el.setAttribute('data-phase', 'run'));
    }
    const runStyles = await page.evaluate(() => {
      const pick = sel => {
        const el = document.querySelector(sel);
        const before = getComputedStyle(el, '::before');
        const self = getComputedStyle(el);
        const dot = getComputedStyle(el.querySelector('.dot'));
        return {
          anim: before.animationName,
          bg: before.backgroundImage,
          shadow: self.boxShadow,
          rowBg: self.backgroundColor,
          dot: dot.display === 'none' ? 'none' : `${dot.backgroundColor} ${dot.boxShadow}`,
        };
      };
      return {
        home: pick('.home'),
        unselected: pick('.node[data-id="a"]'),
        selected: pick('.node[data-id="a.b"]'),
      };
    });
    for (const [k, s] of Object.entries(runStyles)) {
      assert.equal(s.anim, 'none', `${k} 在 reduced-motion 下不应跑流光动画`);
      assert.equal(s.bg, 'none', `${k} 在 reduced-motion 下不应画流光背景`);
      assert.notEqual(s.rowBg, idle[k], `${k} 在忙时底色不同`);
      assert.ok(['none', 'rgba(0, 0, 0, 0) none'].includes(s.dot), `${k} 在忙不画圆点：圆点只表示要你看`);
    }
    assert.notEqual(runStyles.unselected.shadow, 'none', '未选中在忙节点应有左侧静态指示条');

    // 3. .cb-loading::before 在 reduced-motion 下停止旋转并保留静态可见圆弧
    const loadingStyle = await page.evaluate(() => {
      const d = document.createElement('div');
      d.className = 'cb-loading';
      document.body.appendChild(d);
      const cs = getComputedStyle(d, '::before');
      const out = { anim: cs.animationName, width: parseFloat(cs.width), bg: cs.backgroundImage };
      d.remove();
      return out;
    });
    assert.equal(loadingStyle.anim, 'none', '.cb-loading 在 reduced-motion 下应停止旋转');
    assert.ok(loadingStyle.width >= 20 && loadingStyle.bg.includes('conic-gradient'), '.cb-loading 在 reduced-motion 下应保留静态可见圆弧');

    // 4. 纯键盘 :focus-visible 焦点环（外壳：#treeq 与 #fold）
    await page.keyboard.press('Tab');
    const searchFocus = await page.evaluate(() => {
      const el = document.getElementById('treeq');
      el.focus({ focusVisible: true });
      const cs = getComputedStyle(el);
      return { style: cs.outlineStyle, width: parseFloat(cs.outlineWidth), matched: el.matches(':focus-visible') };
    });
    assert.equal(searchFocus.matched, true, '#treeq 应处于 :focus-visible');
    assert.notEqual(searchFocus.style, 'none', '#treeq 键盘焦点环不应被抹除');
    assert.ok(searchFocus.width >= 2, '#treeq 键盘焦点环宽度应 >= 2px');

    const foldFocus = await page.evaluate(() => {
      const el = document.getElementById('fold');
      el.focus({ focusVisible: true });
      const cs = getComputedStyle(el);
      return { style: cs.outlineStyle, width: parseFloat(cs.outlineWidth), matched: el.matches(':focus-visible') };
    });
    assert.equal(foldFocus.matched, true, '#fold 应处于 :focus-visible');
    assert.notEqual(foldFocus.style, 'none', '#fold 键盘焦点环不应被抹除');
    assert.ok(foldFocus.width >= 2, '#fold 键盘焦点环宽度应 >= 2px');

    // 5. 英文模式 #homecaret 翻译为 Collapse
    await page.goto(`${base}/?lang=en`);
    await page.waitForSelector('.node[data-id="a.b"]');
    const enLabel = await page.$eval('#homecaret', el => el.getAttribute('aria-label'));
    assert.equal(enLabel, 'Collapse');
  } finally {
    await ctx.close();
    box.server.closeAllConnections?.();
    await new Promise(r => box.server.close(r));
    await box.close?.().catch?.(() => {});
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('真实渲染（对话页）：.say .tbtn / .say .pick / .menu .item 键盘焦点环与 reduced-motion 降级', { skip }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    const json = body => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'k', name: '测试' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', text: '你好' }], phase: 'done', now: Date.now() })}\n\n`);
      return;
    }
  });
  const ctx = await browser.newContext({ viewport: { width: 900, height: 700 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  try {
    await page.goto(`${srv.base}/term/chat?id=k`);
    await page.waitForSelector('.say .tbtn');
    await page.keyboard.press('Tab');
    const res = await page.evaluate(() => {
      const check = el => {
        el.focus({ focusVisible: true });
        const cs = getComputedStyle(el);
        return { style: cs.outlineStyle, width: parseFloat(cs.outlineWidth), matched: el.matches(':focus-visible') };
      };
      const tbtn = check(document.querySelector('.say .tbtn'));
      const pick = document.createElement('button');
      pick.className = 'pick';
      pick.type = 'button';
      pick.textContent = 'Model';
      document.querySelector('.say .tleft').appendChild(pick);
      const pickRes = check(pick);
      pick.remove();

      const menu = document.createElement('div');
      menu.className = 'menu';
      const item = document.createElement('button');
      item.className = 'item';
      item.type = 'button';
      item.textContent = 'Test';
      menu.appendChild(item);
      document.body.appendChild(menu);
      const itemRes = check(item);
      menu.remove();

      const syncbar = document.createElement('div');
      syncbar.className = 'syncbar';
      document.body.appendChild(syncbar);
      const syncAnim = getComputedStyle(syncbar, '::after').animationName;
      syncbar.remove();

      return { tbtn, pick: pickRes, item: itemRes, syncAnim };
    });
    for (const [name, r] of [['.say .tbtn', res.tbtn], ['.say .pick', res.pick], ['.menu .item', res.item]]) {
      assert.equal(r.matched, true, `${name} 应处于 :focus-visible`);
      assert.notEqual(r.style, 'none', `${name} 键盘焦点环不应被抹除`);
      assert.ok(r.width >= 2, `${name} 键盘焦点环宽度应 >= 2px`);
    }
    assert.equal(res.syncAnim, 'none', '.syncbar::after 在 reduced-motion 下应停止动效');
  } finally {
    await ctx.close();
    srv.close();
  }
});
