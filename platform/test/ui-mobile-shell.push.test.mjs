// 手机界面回归：无头浏览器里按手机尺寸点一遍，拦下修过又坏的界面问题。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser, phonePage } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
const ui = { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' };
test.after(() => browser?.close());

// 对话页单独起：/term/chat 和同目录文件取 lib/agent/，/raw/catbox/ 取平台目录；
// 发出去的话记下来；fail 里写的路径按次数先回 500
async function chatServer({ fail = {} } = {}) {
  const sent = [], hits = {};
  const srv = await chatPageServer(async (req, res, p) => {
    hits[p] = (hits[p] || 0) + 1;
    if (fail[p] && hits[p] <= fail[p]) { res.writeHead(500); return res.end(); }
    if (p === '/term/api/agent/send') {
      let b = ''; for await (const c of req) b += c;
      sent.push(JSON.parse(b || '{}').text);
      res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"ok":true}');
    }
    // 别的接口照原样回 404（对话页按连不上处理）
    if (p.startsWith('/term/api/') || p.startsWith('/api/')) { res.writeHead(404); return res.end(); }
  });
  return { server: srv.server, sent, hits, base: srv.base };
}

test('手机：在列表里选了别的对话，立刻切到对话那一栏；不重建左栏树、懒加载右栏并控制 iframe 上限', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ui-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  const ids = ['aa', 'bb', 'cc', 'dd'];
  for (const id of ids) {
    await mkdir(path.join(top, id, '.catbox'), { recursive: true });
    await writeFile(path.join(top, id, '.catbox', 'chat.json'), JSON.stringify({ id, name: id }));
  }
  await writeFile(path.join(home, 'roots.json'), JSON.stringify(ids.map(id => ({ id, dir: path.join(top, id) }))));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await phonePage(browser);
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForSelector('.node[data-id="bb"] button.name');
    await page.tap('.mtop-tabs button[data-pane="left"]');
    await page.waitForFunction(() => document.getElementById('cols').scrollLeft < 2);
    await page.evaluate(() => { window.__bbEl = document.querySelector('.node[data-id="bb"]'); });
    await page.tap('.node[data-id="bb"] button.name');
    await page.waitForFunction(() => document.querySelector('.node[data-id="bb"]')?.getAttribute('aria-current') === 'true');
    await page.waitForFunction(() => document.querySelector('.mtop-tabs button[data-pane="mid"]')?.getAttribute('aria-selected') === 'true');
    const rightImmediate = await page.evaluate(() => [...document.querySelectorAll('#views > *')].filter(v => !v.hasAttribute('data-off')).length);
    assert.equal(rightImmediate, 0, '切栏瞬间不抢占主线程渲染右栏');
    await page.waitForFunction(() => [...document.querySelectorAll('#views > *')].filter(v => !v.hasAttribute('data-off')).length > 0);
    const check = await page.evaluate(() => ({
      at: Math.abs(document.getElementById('mid').getBoundingClientRect().left - document.getElementById('cols').getBoundingClientRect().left),
      sameNode: document.querySelector('.node[data-id="bb"]') === window.__bbEl,
      talksVisible: [...document.querySelectorAll('#talks iframe')].filter(f => !f.hasAttribute('data-off')).length,
    }));
    assert.ok(check.at < 2, `选完应切到对话那一栏（对话栏离左边 ${check.at}px）`);
    assert.equal(check.sameNode, true, '切换选中项原地改高亮，不重建整棵左栏树 DOM');
    assert.equal(check.talksVisible, 1, '切栏结束后目标对话 iframe 可见');
    // 连续切换 4 个对话：手机端缓存的对话 iframe 最多保留 3 个
    for (const id of ['aa', 'cc', 'dd']) {
      await page.tap('.mtop-tabs button[data-pane="left"]');
      await page.waitForFunction(() => document.getElementById('cols').scrollLeft < 2);
      await page.tap(`.node[data-id="${id}"] button.name`);
      await page.waitForFunction(k => [...document.querySelectorAll('#talks iframe')].some(f => !f.hasAttribute('data-off') && f.src.includes(`id=${k}`)), id, { timeout: 3000 });
    }
    const talkCount = await page.evaluate(() => document.querySelectorAll('#talks iframe').length);
    assert.ok(talkCount <= 3, `手机端最多保留 3 个对话 iframe（实际 ${talkCount}）`);
  } finally {
    await page.context().close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('宽屏拉窄（窗口拉窄、平板转竖）、手机转向：停在对话那一栏，页签跟着对', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ui-'));
  const home = path.join(top, 'home');
  await mkdir(path.join(top, 'aa', '.catbox'), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(top, 'aa', '.catbox', 'chat.json'), JSON.stringify({ id: 'aa', name: 'aa' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'aa', dir: path.join(top, 'aa') }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await ctx.newPage();
  const midAt = () => page.evaluate(() => Math.abs(document.getElementById('mid').getBoundingClientRect().left - document.getElementById('cols').getBoundingClientRect().left));
  const tabOn = () => page.evaluate(() => document.querySelector('.mtop-tabs button[aria-selected="true"]')?.dataset.pane);
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForSelector('.node[data-id="aa"] button.name');
    await page.click('.node[data-id="aa"] button.name');
    await page.setViewportSize({ width: 390, height: 844 });
    // 拉窄了、翻到对话那一栏停稳（等不到下面照实报）
    const at = (w, pane) => page.waitForFunction(([w, pane]) => innerWidth === w && Math.abs(document.getElementById(pane).getBoundingClientRect().left - document.getElementById('cols').getBoundingClientRect().left) < 2, [w, pane], { timeout: 5000 }).catch(() => {});
    await at(390, 'mid');
    assert.ok(await midAt() < 2, `拉窄后停在对话那一栏（离左边 ${await midAt()}px）`);
    assert.equal(await tabOn(), 'mid');
    // 窄屏里换去页面那一栏，再转向（宽度变了还是窄屏）：仍停在页面那一栏
    await page.click('.mtop-tabs button[data-pane="right"]');
    await page.waitForFunction(() => document.querySelector('.mtop-tabs button[data-pane="right"]')?.getAttribute('aria-selected') === 'true');
    await at(390, 'right');   // 翻页翻完
    await page.setViewportSize({ width: 700, height: 390 });
    await at(700, 'right');
    const rightAt = await page.evaluate(() => Math.abs(document.getElementById('right').getBoundingClientRect().left - document.getElementById('cols').getBoundingClientRect().left));
    assert.ok(rightAt < 2, `转向后还停在页面那一栏（离左边 ${rightAt}px）`);
    assert.equal(await tabOn(), 'right');
  } finally {
    await ctx.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('上级名字很长、层很深：顶上挤上级那一串，正在看的这段的名字整个露着（手机、电脑都是）', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ui-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  let dir = path.join(top, 'a'), id = 'a';
  await mkdir(path.join(dir, '.catbox'), { recursive: true });
  await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id: 'a', name: '第一层一个相当长的对话名字用来看看会不会挤爆' }));
  for (const k of ['b', 'c', 'd']) {
    dir = path.join(dir, k); id = `${id}.${k}`;
    await mkdir(path.join(dir, '.catbox'), { recursive: true });
    await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id: k, name: k === 'd' ? '现在这段' : `第${k}层又是一个相当长的对话名字` }));
  }
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'a', dir: path.join(top, 'a') }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  try {
    for (const vp of [{ width: 390, height: 844 }, { width: 1280, height: 820 }]) {
      const ctx = await browser.newContext({ viewport: vp });
      const page = await ctx.newPage();
      try {
        await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
        await page.waitForSelector('.node[data-id="a.b.c.d"] button.name', { state: 'attached' });
        await page.evaluate(() => document.querySelector('.node[data-id="a.b.c.d"] button.name').click());
        await page.waitForFunction(() => /现在这段/.test(document.querySelector('#where .htitle')?.textContent || ''));
        const got = await page.$eval('#where .hname', e => ({ text: e.textContent, full: e.scrollWidth <= e.clientWidth + 1, right: e.getBoundingClientRect().right, bar: e.closest('.bar').getBoundingClientRect().right }));
        assert.equal(got.text, '现在这段');
        assert.ok(got.full && got.right <= got.bar, `${vp.width} 宽：正在看的这段名字整个露着（${JSON.stringify(got)}）`);
      } finally { await ctx.close(); }
    }
  } finally {
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('右栏两页同名：各开各的，不一起亮', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ui-'));
  const home = path.join(top, 'home'), dir = path.join(top, 'r');
  await mkdir(path.join(dir, '.catbox'), { recursive: true }); await mkdir(home, { recursive: true });
  await writeFile(path.join(dir, 'a.html'), '<p id="who">甲页</p>'); await writeFile(path.join(dir, 'b.html'), '<p id="who">乙页</p>');
  await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id: 'r', name: '报告', tabs: [{ name: '报告', file: 'a.html' }, { name: '报告', file: 'b.html' }] }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'r', dir }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await ctx.newPage();
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForSelector('.node[data-id="r"] button.name');
    await page.click('.node[data-id="r"] button.name');
    await page.waitForFunction(() => [...document.querySelectorAll('#tabs button')].filter(b => b.textContent.trim() === '报告').length === 2);
    const state = () => page.evaluate(() => ({ on: [...document.querySelectorAll('#tabs button')].filter(b => b.textContent.trim() === '报告').map(b => b.getAttribute('aria-selected')), src: [...document.querySelectorAll('#views iframe')].filter(f => !f.closest('[data-off]') && getComputedStyle(f).visibility !== 'hidden' && /\/raw\/r\//.test(f.src)).map(f => new URL(f.src).pathname) }));
    // 点完等页签亮好、那一页的框建好（机器忙时要久一点），再多等一会儿看会不会有别的页也露出来
    const shown = async i => {
      await page.evaluate(i => [...document.querySelectorAll('#tabs button')].filter(b => b.textContent.trim() === '报告')[i].click(), i);
      for (let k = 0; k < 100; k++) { const st = await state(); if (st.on[i] === 'true' && st.src.length) break; await page.waitForTimeout(100); }
      // 两页的框都载完（迟到的载完事件不会再把别的页翻出来），再过两帧看有没有别的页露出来
      await page.waitForFunction(() => { const fs = [...document.querySelectorAll('#views iframe')].filter(f => /\/raw\/r\//.test(f.src)); return fs.length && fs.every(f => { try { return f.contentDocument?.readyState === 'complete' && f.contentDocument.location.href !== 'about:blank'; } catch { return false; } }); });
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      return state();
    };
    assert.deepEqual(await shown(1), { on: ['false', 'true'], src: ['/raw/r/b.html'] }, '点第二页开的是乙页，只亮它');
    assert.deepEqual(await shown(0), { on: ['true', 'false'], src: ['/raw/r/a.html'] }, '点回第一页');
  } finally {
    await ctx.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('手机：输入框有焦点时点一下发送就发出去，键盘不收（焦点留在输入框）', ui, async () => {
  const s = await chatServer();
  const page = await phonePage(browser);
  try {
    await page.goto(`${s.base}/term/chat?id=x&phone=1`);
    await page.waitForFunction(() => document.documentElement.classList.contains('booted'));
    // 这里没有真的对话服务，「正在打开」的遮罩会一直盖着：拿掉它，只测点发送这一下
    await page.addStyleTag({ content: '#cover { display: none !important; }' });
    await page.tap('#text');
    await page.fill('#text', '你好');
    await page.tap('#go');
    await page.waitForFunction(() => !document.getElementById('text').value);
    assert.deepEqual(s.sent, ['你好'], '点一下就发出去');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'text', '焦点留在输入框');
  } finally {
    await page.context().close();
    s.server.close();
  }
});

test('手机：技能清单晚到也能点选待办技能，显示标签并带着前缀发送', ui, async () => {
  const s = await chatPageServer((req, res, p) => {
    if (p !== '/term/api/agent/stream') return;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ op: 'reset', phase: 'run', items: [] })}\n\n`);
  });
  const page = await phonePage(browser);
  try {
    await page.goto(`${s.base}/term/chat?id=x&phone=1`);
    await page.locator('#go[aria-label="停"]').waitFor({ timeout: 5000 });
    await page.tap('#text');
    await page.fill('#text', '/todo');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', {
      source: window, data: { catbox: 'slash', skills: [{ name: 'todo', description: '加待办' }] },
    })));
    const pickTodo = async () => {
      await page.getByRole('option', { name: /^\/todo/ }).tap({ timeout: 3000 });
      const label = page.locator('#say .skilltag');
      assert.equal(await label.isVisible(), true, '选中后输入框里有技能标签');
      assert.equal(await label.textContent(), '/todo');
      assert.equal(await label.locator('[translate="no"]').innerText(), 'todo');
      assert.equal(await page.inputValue('#text'), '');
      assert.equal(await page.getAttribute('#go', 'aria-label'), '发送', '输入框只有技能标签时也显示发送钮');
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'text');
    };
    await pickTodo();
    await page.getByRole('button', { name: '去掉技能' }).tap();
    assert.equal(await page.locator('#say .skilltag').count(), 0);
    assert.equal(await page.getAttribute('#go', 'aria-label'), '停');
    await page.fill('#text', '/todo');
    await pickTodo();
    await page.fill('#text', '核对明天的安排');
    const [request] = await Promise.all([
      page.waitForRequest(r => r.url().includes('/api/agent/send?'), { timeout: 3000 }),
      page.tap('#go'),
    ]);
    assert.equal(request.postDataJSON().text, '/todo 核对明天的安排');
    assert.equal(await page.locator('#log .me .skilltag').textContent(), '/todo');
    assert.equal(await page.locator('#say .skilltag').count(), 0);
  } finally {
    await page.context().close();
    s.close();
  }
});

test('对话页：样式没加载好只显示加载点；加载失败自动重取，好了才露出页面', ui, async () => {
  const s = await chatServer({ fail: { '/term/chat.css': 2 } });
  const page = await phonePage(browser);
  try {
    await page.goto(`${s.base}/term/chat?id=x&phone=1`);
    await page.waitForFunction(() => document.documentElement.classList.contains('booted'), null, { timeout: 15000 });
    assert.equal(s.hits['/term/chat.css'], 3, '失败两次后第三次取到');
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('go')).borderRadius), '50%', '样式真的用上了');
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('boot')).display), 'none');
  } finally {
    await page.context().close();
    s.server.close();
  }
  const dead = await chatServer({ fail: { '/term/chat.css': 99 } });
  const p2 = await phonePage(browser);
  try {
    await p2.goto(`${dead.base}/term/chat?id=x&phone=1`);
    // 等页面脚本跑起来、样式表已经失败重取过两轮（每轮都失败）：这时候还该是加载点
    for (const end = Date.now() + 15000; !((dead.hits['/term/chat.css'] || 0) >= 3 && await p2.evaluate(() => !!window.catboxCss && document.readyState === 'complete')); await p2.waitForTimeout(50)) if (Date.now() > end) assert.fail('等不到样式表重取两轮');
    const st = await p2.evaluate(() => ({ booted: document.documentElement.classList.contains('booted'), boot: getComputedStyle(document.getElementById('boot')).display, say: getComputedStyle(document.getElementById('say')).visibility }));
    assert.deepEqual(st, { booted: false, boot: 'block', say: 'hidden' }, '一直取不到样式就一直是加载点，不露出白底输入框');
  } finally {
    await p2.context().close();
    dead.server.close();
  }
});

test('电脑上左栏、中栏拖宽过再把窗口缩窄：右栏不被挤没（至少留 260px），整页不横着溢出', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ui-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1400, height: 820 } });
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForSelector('#cols');
    // 拖分隔线拖到头记下的宽度
    await page.evaluate(() => { document.documentElement.style.setProperty('--left', '420px'); document.documentElement.style.setProperty('--midw', '900px'); });
    for (const w of [1400, 1100, 780]) {
      await page.setViewportSize({ width: w, height: 820 });
      await page.waitForFunction(w => innerWidth === w, w);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      const got = await page.evaluate(() => ({ right: document.getElementById('right').getBoundingClientRect().width, mid: document.getElementById('mid').getBoundingClientRect().width, page: document.documentElement.scrollWidth }));
      assert.ok(got.right >= 259 && got.mid >= 319 && got.page === w, `${w}：${JSON.stringify(got)}`);
    }
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('手机：在「页面」里换语言，外壳重载完还停在「页面」，不翻回对话', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ui-lang-'));
  const home = path.join(top, 'home');
  await mkdir(path.join(top, 'aa', '.catbox'), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(top, 'aa', '.catbox', 'chat.json'), JSON.stringify({ id: 'aa', name: 'aa' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'aa', dir: path.join(top, 'aa') }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await phonePage(browser);
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForSelector('.node[data-id="aa"] button.name');
    await page.tap('.mtop-tabs button[data-pane="right"]');
    await page.waitForFunction(() => document.body.dataset.pane === 'right');
    // 设置页换了语言：同一浏览器里广播一声，外壳整页重载
    const loaded = page.waitForEvent('load');
    await page.evaluate(() => new BroadcastChannel('catbox-theme').postMessage('lang'));
    await loaded;
    await page.waitForSelector('.node[data-id="aa"] button.name');
    await page.waitForFunction(() => document.querySelector('.mtop-tabs button[data-pane="right"]')?.getAttribute('aria-selected') === 'true', null, { timeout: 8000 });
  } finally {
    await page.context().close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// 安卓系统字号调大只放大字：这里把顶上三个钮和底部页签的字放大一倍来顶
test('手机：系统字号调到两倍，顶上三个钮不压两边的钮、底部页签的字不被裁', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ui-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'theme.json'), JSON.stringify({ lang: 'en' }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await phonePage(browser);
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.tap('.mtop-tabs button[data-pane="right"]');
    await page.waitForFunction(() => document.body.dataset.pane === 'right' && document.querySelector('#tabs button .tlabel'));
    const look = () => page.evaluate(() => {
      const box = e => e.getBoundingClientRect(), tabs = [...document.querySelectorAll('.mtop-tabs button')].map(box);
      const label = document.querySelector('#tabs button .tlabel'), btn = label.closest('button');
      const range = document.createRange(); range.selectNodeContents(label);
      return { first: tabs[0].left, last: tabs[2].right, between: tabs[1].left - tabs[0].right, full: box(document.getElementById('mtop-full')).right, refresh: box(document.getElementById('mtop-refresh')).left, textBottom: range.getBoundingClientRect().bottom, btnBottom: box(btn).bottom, barBottom: box(document.getElementById('tabs')).bottom };
    });
    const normal = await look();
    assert.ok(normal.between >= 12, `平常字号三个钮之间留着空当：${JSON.stringify(normal)}`);
    await page.addStyleTag({ content: '.mtop-tabs button { font-size: 32px !important; } #tabs button .tlabel { font-size: 22px !important; }' });
    const big = await look();
    assert.ok(big.last <= big.refresh + 1 && big.first >= big.full - 1, `放大后不压两边：${JSON.stringify(big)}`);
    assert.ok(big.textBottom <= big.btnBottom + 1 && big.btnBottom <= big.barBottom + 1, `页签的字整个露着：${JSON.stringify(big)}`);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
