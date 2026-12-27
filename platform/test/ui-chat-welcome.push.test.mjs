// 验证有公开版的项目在空对话显示欢迎区。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('对话列表带上模板欢迎词：写了 welcome 用它，没写用说明', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-welcome-'));
  try {
    const home = path.join(top, 'home'), tpls = path.join(top, 'templates'), a = path.join(top, 'a');
    const tpl = async (id, cfg) => { await mkdir(path.join(tpls, id), { recursive: true }); await writeFile(path.join(tpls, id, 'template.json'), JSON.stringify(cfg)); };
    await tpl('vid', { name: '视频', description: '一条视频', welcome: '这是一条视频。可以：\n· 剪', en: { name: 'Video', description: 'One video', welcome: 'One video:\n· Cut' } });
    await tpl('plain', { name: '普通', description: '普通说明', en: { name: 'Plain', description: 'Plain one' } });
    const chat = async (dir, j) => { await mkdir(path.join(dir, '.catbox'), { recursive: true }); await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify(j)); };
    await chat(a, { id: 'a', name: '甲', template: 'vid' });
    await chat(path.join(a, 'b'), { id: 'b', name: '乙', template: 'plain' });
    await chat(path.join(a, 'c'), { id: 'c', name: '丙' });
    await chat(path.join(a, 'd'), { id: 'd', name: '丁', welcomeKey: 'play-money' });
    await mkdir(home, { recursive: true });
    await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'a', dir: a }]));
    const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: tpls, agentOptions: { models: async () => ({}) } });
    await new Promise(r => box.server.listen(0, '127.0.0.1', r));
    try {
      const j = await (await fetch(`http://127.0.0.1:${box.server.address().port}/api/chat/list`)).json();
      const w = id => j.chats.find(x => x.id === id)?.welcome;
      assert.deepEqual(w('a'), { zh: '这是一条视频。可以：\n· 剪', en: 'One video:\n· Cut' });
      assert.deepEqual(w('a.b'), { zh: '普通说明', en: 'Plain one' }, '没写 welcome 用说明');
      assert.equal(w('a.c'), undefined, '空对话不带');
      const tree = await (await fetch(`http://127.0.0.1:${box.server.address().port}/api/tree`)).json();
      assert.equal(tree.nodes.find(x => x.id === 'a.d').welcomeKey, 'play-money');
      assert.equal(tree.nodes.find(x => x.id === 'a.c').welcomeKey, undefined);
    } finally { box.server.closeAllConnections?.(); box.server.close(); }
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
const json = (res, data, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
};
const reset = (res, items = []) => res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`);

test('有欢迎文案的空对话：发消息后收起，清空后重新显示', { skip }, async () => {
  const nodes = [
    { id: 'm', template: 'media', icon: '/raw/catbox/web/logo.svg' }, { id: 'm.v', template: 'vibecut' },
    { id: 'm.l', template: 'live' }, { id: 't', template: 'trip-planner' },
    { id: 'coins', welcomeKey: 'play-money' },
    { id: 'plain', template: '' }, { id: 'personal', template: 'life' },
  ];
  let push;
  const srv = await chatPageServer((req, res, p) => {
    if (p === '/api/tree') return json(res, { nodes });
    if (p === '/api/templates') return json(res, { templates: [{ id: 'vibecut' }] });
    if (p === '/term/api/open') return json(res, { kind: 'chat' });
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      push = items => reset(res, items);
      push([]);
    }
  });
  const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
  try {
    const show = async (id, lang = 'zh') => {
      await page.goto(`${srv.base}/term/chat?id=${id}&lang=${lang}`);
      await page.locator('.welcome .welcome-label').waitFor();
      return page.locator('.welcome button').allTextContents();
    };
    assert.deepEqual(await show('m'), ['新建剪辑']);
    assert.equal(await page.locator('.welcome-logo').getAttribute('src'), nodes[0].icon);
    await page.evaluate(() => addEventListener('message', event => {
      if (event.data?.catbox === 'new-chat') document.body.dataset.child = JSON.stringify(event.data);
    }));
    await page.getByRole('button', { name: '新建剪辑' }).click();
    await page.waitForFunction(() => document.body.dataset.child === '{"catbox":"new-chat","template":"vibecut","child":true}');
    assert.deepEqual(await show('m.l'), ['准备开播', '查看观众留言', '从回放挑片段']);
    assert.deepEqual(await show('t'), ['规划行程', '整理预订', '列行前清单']);
    assert.match(await page.locator('.welcome-detail').innerText(), /路线地图/);
    assert.deepEqual(await show('coins', 'en'), ['Design a set of play money', 'Change denominations and counts', 'Preview both sides for printing']);
    assert.match(await page.locator('.welcome-detail').innerText(), /aligned fronts and backs/);
    assert.deepEqual(await show('m.v', 'en'), ['Write a script', 'Start editing', 'Prepare to publish']);
    assert.equal(await page.locator('.welcome-label').innerText(), 'Try these');
    const layout = await page.locator('.welcome').evaluate(section => {
      const buttons = [...section.querySelectorAll('button')];
      return {
        backgrounds: [section, ...buttons].map(e => getComputedStyle(e).backgroundColor),
        borders: buttons.map(e => getComputedStyle(e).borderTopWidth),
        lefts: new Set(buttons.map(e => e.getBoundingClientRect().left)).size,
        tops: new Set(buttons.map(e => e.getBoundingClientRect().top)).size,
      };
    });
    assert.deepEqual(layout, { backgrounds: Array(4).fill('rgba(0, 0, 0, 0)'), borders: Array(3).fill('0px'), lefts: 1, tops: 3 });
    await page.getByRole('button', { name: 'Write a script' }).click();
    assert.equal(await page.inputValue('textarea'), 'Write a script');
    assert.equal(await page.locator('.row.me').count(), 0);
    push([{ k: 'me', text: 'Write a script', at: Date.now() }]);
    await page.locator('.welcome').waitFor({ state: 'detached' });
    push([]);
    await page.locator('.welcome').waitFor();
    for (const id of ['plain', 'personal']) {
      const loaded = page.waitForResponse(r => new URL(r.url()).pathname === '/api/tree');
      await page.goto(`${srv.base}/term/chat?id=${id}`);
      await (await loaded).finished();
      await page.locator('#cover').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('.welcome').count(), 0);
    }
  } finally { await page.close(); srv.close(); }
});

test('猫窝欢迎区：标志、完整仓库网址与中英文文案，按模板安装状态执行操作', { skip }, async () => {
  let templates = [];
  let fail = true;
  let allowRead;
  const hold = new Promise(resolve => { allowRead = resolve; });
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/templates') { await hold; return json(res, { templates }, fail ? 500 : 200); }
    if (p === '/term/api/open') return json(res, { kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); reset(res); }
  });
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  try {
    const section = page.locator('.welcome');
    const repos = ['catbox', 'travelcat', 'cupcat', 'catmoney'].map(repo => `https://github.com/guigulaoshi/${repo}`);
    for (const lang of ['en', 'zh']) {
      await page.goto(`${srv.base}/term/chat?id=catbox&lang=${lang}`);
      await section.waitFor();
      await page.waitForFunction(() => {
        const logos = [...document.querySelectorAll('.welcome img')];
        return logos.length === 4 && logos.every(img => img.complete && img.naturalWidth > 0);
      });
      const links = await section.getByRole('link').evaluateAll(nodes => nodes.map(a => [a.textContent, a.href]));
      assert.deepEqual(links, repos.map(url => [url, url]));
      const layout = await section.evaluate(root => ({
        logoOnTop: root.querySelector('.welcome-logo').getBoundingClientRect().bottom <= root.querySelector('.welcome-intro').getBoundingClientRect().top,
        scrollLeft: root.parentElement.scrollWidth - root.parentElement.clientWidth,
        scrollTop: root.parentElement.scrollTop,
      }));
      assert.deepEqual(layout, { logoOnTop: true, scrollLeft: 0, scrollTop: 0 });
      const logoOffsets = await section.locator('.welcome-action:has(img)').evaluateAll(rows => rows.map(row => {
        const text = document.createRange();
        text.selectNodeContents(row.querySelector('button'));
        return row.querySelector('img').getBoundingClientRect().top - text.getBoundingClientRect().top;
      }));
      assert.ok(logoOffsets.every(offset => Math.abs(offset) <= 5), `推荐标志上沿应贴近标题文字：${logoOffsets}`);
      if (lang === 'en') {
        assert.equal(await section.locator('.welcome-intro').innerText(), 'CatBox is your customizable workspace.');
        assert.deepEqual(await section.getByRole('button').allTextContents(), ['TravelCat', 'CupCat Creator', 'CatMoney Play Money', 'Build something of your own']);
        await section.getByRole('button', { name: 'CatMoney Play Money' }).click();
        assert.equal(await page.inputValue('textarea'), `Make a set of play money with CatMoney and show me a preview first. If needed, install the play-money skill from ${repos[3]}.`);
        await page.locator('textarea').fill('');
      }
    }
    assert.equal(await section.locator('.welcome-intro').innerText(), '猫窝是你的自定义工作台。');
    assert.deepEqual(await section.getByRole('button').allTextContents(), ['旅游猫 TravelCat', '哈基杯 CupCat', 'CatMoney 游戏钞', '做你自己想做的东西']);
    assert.match(await section.locator('.welcome-detail').innerText(), /每段对话都可以是一款软件/);
    const media = section.getByRole('button', { name: '哈基杯 CupCat' });
    await media.click();
    await section.locator('.cb-loading.inline').waitFor();
    allowRead();
    await section.getByText('没连上，稍后再试').waitFor();
    assert.equal(await page.inputValue('textarea'), '');
    fail = false;
    await media.click();
    await page.waitForFunction(url => document.querySelector('textarea').value.includes(url), repos[2]);
    assert.equal(await page.locator('.row.me').count(), 0);
    await section.getByRole('button', { name: 'CatMoney 游戏钞' }).click();
    assert.match(await page.inputValue('textarea'), /预览.*github\.com\/guigulaoshi\/catmoney/);
    await page.evaluate(() => addEventListener('message', event => {
      if (event.data?.catbox === 'new-chat') document.body.dataset.template = event.data.template;
    }));
    templates = [{ id: 'media', name: '自媒体' }];
    await media.click();
    await page.waitForFunction(() => document.body.dataset.template === 'media');
    await section.getByRole('button', { name: '做你自己想做的东西' }).click();
    await page.waitForFunction(() => document.body.dataset.template === '');
  } finally { allowRead(); await page.close(); srv.close(); }
});

test('欢迎区：读的时候转圈，读失败下次连上再读；第一句没发出去欢迎区还在；图标取不到不留破图', { skip }, async () => {
  let gate = Promise.withResolvers(), broken = false, streams = [];
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/tree') { await gate.promise; return broken ? json(res, {}, 503) : json(res, { nodes: [{ id: 'm', template: 'media', icon: '/none.svg' }] }); }
    if (p === '/term/api/open') return json(res, { kind: 'chat' });
    if (p === '/term/api/agent/send') return json(res, {}, 409);
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); streams.push(res); reset(res); }
  });
  const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=m&lang=zh`);
    await page.waitForSelector('.welcome-wait');
    broken = true; gate.resolve();
    await page.waitForSelector('.welcome-wait', { state: 'detached' });
    assert.equal(await page.locator('.welcome').count(), 0);
    broken = false;
    for (const s of streams) s.end();   // 断了重连
    await page.locator('.welcome .welcome-label').waitFor();
    await page.waitForFunction(() => { const i = document.querySelector('.welcome-logo'); return !i || (i.complete && i.naturalWidth > 0); });
    const sent = page.waitForResponse(r => r.url().includes('/api/agent/send'));
    // 手机横屏下欢迎页超过两屏高时，空对话也不显示「↓ 到底部」圆钮遮挡标题
    await page.setViewportSize({ width: 844, height: 390 });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await page.locator('#tobottom').isHidden(), true, '空对话欢迎页不应显示到底部圆钮');
    await page.setViewportSize({ width: 360, height: 720 });
    await page.fill('#text', '你好');
    await page.click('#go');
    await sent;
    await page.locator('.welcome .welcome-label').waitFor();
    assert.equal(await page.inputValue('#text'), '你好');
  } finally { await page.close(); srv.close(); }
});
