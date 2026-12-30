// 左栏区分前台响应与本对话后台任务。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { busyInBackground } from '../core/waiting.mjs';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('busyInBackground：后台命令和正在跑的测试算后台忙', () => {
  const nodes = [{ id: 'a', kind: 'talk', parent: '' }, { id: 'j', kind: 'job', parent: 'a', name: '后台命令', task: '打包', phase: 'run' }];
  const live = { commit: { pid: 1, doing: ['核心那批'], chat: 'e' } };
  assert.deepEqual([...busyInBackground(nodes, live)].sort(), ['a', 'e']);
});

test('跨对话派发：接收方执行，发起方的后台列表、左栏和运行详情保持空闲', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-dispatch-idle-'));
  const home = path.join(top, 'home');
  const sender = path.join(top, 'sender');
  const target = path.join(top, 'target');
  for (const [id, dir] of [['sender', sender], ['target', target]]) {
    await mkdir(path.join(dir, '.catbox'), { recursive: true });
    await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id, name: id }));
  }
  await mkdir(path.join(home, 'run'), { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'sender', dir: sender }, { id: 'target', dir: target }]));
  await writeFile(path.join(home, 'run', 'term.json'), JSON.stringify({ port: 4501, token: 'fixture' }));
  let started = false;
  const box = createCatbox({
    home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'),
    agentOptions: { models: async () => ({}) },
    clusterOptions: { ps: async () => '' },
    fetchImpl: async url => {
      const { pathname } = new URL(url);
      if (pathname === '/api/open') return Response.json({ kind: 'chat' });
      if (pathname === '/api/agent/send') {
        started = true;
        return Response.json({});
      }
      if (pathname === '/api/sessions') return Response.json({ sessions: [{ id: 'target', phase: started ? 'run' : 'idle' }] });
      return Response.json({ items: [] });
    },
  });
  await new Promise(resolve => box.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const get = route => fetch(base + route).then(r => r.json());
  try {
    const dispatch = await fetch(base + '/api/chat/send', {
      method: 'POST',
      headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'sender', to: 'target', text: '核对文件' }),
    }).then(r => r.json());
    assert.equal(dispatch.started, true);
    assert.equal(dispatch.callback, true);
    assert.equal(box.relay.relays()[0]?.status, 'run');
    const [tree, cluster, waiting, detail] = await Promise.all([
      get('/api/tree'), get('/api/cluster?talks=1'),
      get('/api/chat/waiting?id=sender'), get('/api/chat/waiting/detail?id=sender'),
    ]);
    assert.equal(tree.nodes.find(n => n.id === 'sender')?.bg, undefined);
    assert.equal(cluster.nodes.some(n => n.id === 'sender'), false);
    assert.equal(cluster.nodes.find(n => n.id === 'target')?.busy, 'run');
    assert.deepEqual(waiting.items, []);
    assert.deepEqual(detail.items, []);
  } finally {
    box.server.closeAllConnections?.();
    await new Promise(resolve => box.server.close(resolve));
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('后台忙：读进程表失败（机器忙）时，正在跑的测试照样算后台忙', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-bgps-'));
  const home = path.join(top, 'home'), a = path.join(top, 'a');
  await mkdir(path.join(a, 'b', '.catbox'), { recursive: true });
  await mkdir(path.join(a, '.catbox'), { recursive: true });
  await writeFile(path.join(a, '.catbox', 'chat.json'), JSON.stringify({ id: 'a', name: '甲' }));
  await writeFile(path.join(a, 'b', '.catbox', 'chat.json'), JSON.stringify({ id: 'b', name: '乙' }));
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'a', dir: a }]));
  await writeFile(path.join(home, 'tests-live.json'), JSON.stringify({ commit: { pid: process.pid, at: Date.now(), doing: ['核心那批'], chat: 'a.b' } }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) }, clusterOptions: { ps: async () => { throw new Error('进程表读不出来'); } } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  try {
    const tree = await fetch(`http://127.0.0.1:${box.server.address().port}/api/tree`).then(r => r.json());
    assert.equal(tree.nodes.find(n => n.id === 'a.b')?.bg, true);
  } finally { box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('左栏：前台在干活底色流光，后台有活名字黄色轻轻起伏，两样各管各的', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-bgbusy-'));
  const home = path.join(top, 'home'), a = path.join(top, 'a');
  const chat = async (dir, j) => { await mkdir(path.join(dir, '.catbox'), { recursive: true }); await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify(j)); };
  await chat(a, { id: 'a', name: '甲' });
  await chat(path.join(a, 'b'), { id: 'b', name: '乙' });
  await chat(path.join(a, 'c'), { id: 'c', name: '丙号对话' });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'a', dir: a }]));
  // 乙在跑测试（tests-live.json 记着起它的对话）：后台忙
  await writeFile(path.join(home, 'tests-live.json'), JSON.stringify({ commit: { pid: process.pid, at: Date.now(), doing: ['核心那批'], chat: 'a.b' } }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    const tree = await fetch(`${base}/api/tree`).then(r => r.json());
    assert.equal(tree.nodes.find(n => n.id === 'a.b')?.bg, true, '/api/tree 给后台忙的对话标 bg');
    assert.equal(tree.nodes.find(n => n.id === 'a.c')?.bg, undefined);

    await page.goto(`${base}/`);
    await page.waitForSelector('.node[data-id="a.b"][data-bg]', { timeout: 8000 });
    // 行底色有过渡动画：关掉，量到的就是立刻的颜色
    await page.addStyleTag({ content: '.tree .node, .home { transition: none !important; }' });
    // 丙前台在干活
    await page.$eval('.node[data-id="a.c"]', e => e.setAttribute('data-phase', 'run'));
    const vp = page.viewportSize();
    await page.setViewportSize({ width: vp.width + 1, height: vp.height });   // 窗口一变就重新按字的位置排流光（手标的 data-phase 没经过重画）
    // 等页面看到新窗口宽度、再画过两帧（窗口变化的处理跑完、样式算好）
    await page.waitForFunction(w => innerWidth === w, vp.width + 1);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const look = sel => page.$eval(sel, e => {
      const label = e.querySelector('.label'), cs = getComputedStyle(label), before = getComputedStyle(e, '::before');
      return {
        text: cs.animationName, fill: cs.webkitTextFillColor, clip: cs.backgroundClip, steps: cs.animationTimingFunction,
        rowAnim: before.animationName, rowBg: before.content !== 'none' && before.backgroundImage !== 'none',
        rowColor: getComputedStyle(e).backgroundColor,
      };
    });
    const bg = await look('.node[data-id="a.b"]'), fg = await look('.node[data-id="a.c"]'), idle = await look('.node[data-id="a"]');
    const plainFg = await page.$eval('.node[data-id="a.c"]', e => { e.removeAttribute('data-phase'); const c = getComputedStyle(e).backgroundColor; e.setAttribute('data-phase', 'run'); return c; });
    assert.equal(fg.rowAnim, 'runmove', '前台忙：底色扫光');
    assert.equal(fg.rowBg, true, '前台忙：有底色光带');
    assert.notEqual(fg.rowColor, plainFg, '前台忙：底色变暖');
    assert.equal(fg.text, 'none', '只前台忙：名字不动');
    assert.equal(bg.text, 'bgpulse', '后台忙：名字暖金闪烁');
    // 一直是黄色：动画两头的颜色都是蜂蜜色混一点墨色（偏黄、不偏红绿），不回到平常的灰
    const yellow = c => { const n = c.match(/-?[\d.]+/g).map(Number); return c.startsWith('oklab') ? n[2] > 0.06 && Math.abs(n[1]) < 0.06 : n[0] > n[2] + 40 && n[1] > n[2] + 20; };
    const ends = await page.$eval('.node[data-id="a.b"] .label', e => e.getAnimations()[0].effect.getKeyframes().map(k => k.color));
    const resolve = cs => page.evaluate(list => list.map(c => { const x = document.createElement('span'); x.style.color = c; document.body.append(x); const v = getComputedStyle(x).color; x.remove(); return v; }), cs);
    for (const c of await resolve(ends)) assert.ok(yellow(c), `后台忙的名字一直是黄色：${c}`);
    assert.equal(bg.rowAnim, 'none', '只后台忙：底色不扫光');
    assert.equal(bg.rowBg, false, '只后台忙：没有底色光带');
    assert.equal(idle.text, 'none', '闲着的名字不动');
    // 名字只变字的颜色和透明度（不把背景裁成文字，那样每帧要重画整块背景、手机发热），动画都卡在低帧率
    for (const x of [bg, fg]) { assert.notEqual(x.clip, 'text', '名字不用背景裁字'); assert.notEqual(x.fill, 'rgba(0, 0, 0, 0)', '字不是透明的'); }
    assert.match(await page.$eval('.node[data-id="a.c"]', e => getComputedStyle(e, '::before').animationTimingFunction), /^steps\(/, '光带按步走');
    // 光带只在显卡上平移（transform），不靠挪背景位置每帧重画
    const band = await page.$eval('.node[data-id="a.c"]', row => {
      const kf = row.getAnimations({ subtree: true }).find(a => a.animationName === 'runmove').effect.getKeyframes();
      return { props: [...new Set(kf.flatMap(k => Object.keys(k)).filter(k => !['offset', 'computedOffset', 'easing', 'composite'].includes(k)))], clip: getComputedStyle(row).overflowX };
    });
    assert.deepEqual(band.props, ['transform'], '光带只动 transform');
    assert.equal(band.clip, 'clip', '伸出去的光带被这一行裁掉');
    assert.equal(await page.$eval('.node[data-id="a.c"] .label', e => e.children.length), 0, '名字不拆成一个个字');
    assert.equal(await page.$eval('.node[data-id="a.c"] .label', e => e.textContent), '丙号对话');
    const off = () => page.$eval('.node[data-id="a.c"]', row => {
      const W = parseFloat(getComputedStyle(row).getPropertyValue('--glow-w'));
      const bandA = row.getAnimations({ subtree: true }).find(a => a.animationName === 'runmove');
      const before = getComputedStyle(row, '::before');
      // 光带格子在窗口里的起点：::before 的左边（行左边 - --gx - 一格）
      const grid = row.getBoundingClientRect().left + parseFloat(before.left);
      return { aligned: Math.abs(((grid % W) + W + W / 2) % W - W / 2), clock: bandA.startTime };
    });
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.node[data-id="a.c"]')).getPropertyValue('--gx').trim() !== '');
    // 窗口变了以后外壳才重排光带（--gx 先是旧值）：机器忙时晚一点，等量到对齐为止（最多 3 秒）再断言
    let o = await off();
    for (let i = 0; i < 60 && !(o.aligned < 1 && o.clock === 0); i++) { await page.waitForTimeout(50); o = await off(); }
    // 光带格子的起点按窗口对齐，动画从同一个时钟起步。
    assert.ok(o.aligned < 1, '光带按窗口对齐（几行是同一道）：' + o.aligned.toFixed(2));
    assert.equal(o.clock, 0, '光带从同一个时钟起步');
    // 前台、后台都忙：底色扫光，名字闪烁，两样各显示各的
    await page.$eval('.node[data-id="a.c"]', e => e.setAttribute('data-bg', '1'));
    const both = await look('.node[data-id="a.c"]');
    assert.deepEqual([both.rowAnim, both.text], ['runmove', 'bgpulse'], '两样都有就两样都显示');
    await page.$eval('.node[data-id="a.c"]', e => e.removeAttribute('data-bg'));

    // 收起父对话：只在个数胶囊上显示藏起来的子对话状态
    const chip = () => page.$eval('.node[data-id="a"]', e => {
      const c = e.querySelector('.count');
      return { glow: getComputedStyle(c, '::before').animationName, pulse: getComputedStyle(c.firstElementChild).animationName, row: getComputedStyle(e, '::before').animationName, label: getComputedStyle(e.querySelector('.label')).animationName };
    });
    await page.click('.node[data-id="a"] .caret');
    await page.waitForSelector('.node[data-id="a"] .count');
    assert.deepEqual(await chip(), { glow: 'none', pulse: 'bgpulse', row: 'none', label: 'none' }, '下级后台忙：胶囊数字闪烁');
    await page.route('**/api/tree*', async r => { const res = await r.fetch(); const j = await res.json(); for (const n of j.nodes || []) if (n.id === 'a.c') n.phase = 'run'; await r.fulfill({ response: res, json: j }); });
    await page.reload();
    await page.waitForSelector('.node[data-id="a"] .count[data-kids~="run"]');
    assert.deepEqual(await chip(), { glow: 'runmove', pulse: 'bgpulse', row: 'none', label: 'none' }, '下级前后台都忙：胶囊同时显示两种动画');
    await writeFile(path.join(home, 'tests-live.json'), '{}');
    await page.waitForFunction(() => document.querySelector('.node[data-id="a"] .count')?.dataset.kids === 'run', null, { timeout: 20000 });
    assert.deepEqual(await chip(), { glow: 'runmove', pulse: 'none', row: 'none', label: 'none' }, '下级前台忙：胶囊底色流光');
    // 展开：胶囊没了，乙的后台忙标记已撤掉
    await page.click('.node[data-id="a"] .caret');
    await page.waitForSelector('.node[data-id="a.b"]');
    assert.equal(await page.$('.node[data-id="a"] .count'), null);
    await page.waitForFunction(() => !document.querySelector('.node[data-id="a.b"]').hasAttribute('data-bg'), null, { timeout: 20000 });
    // 手机：停在对话、页面那一栏时左栏看不见，它的动画全停；滑到左栏才走
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    try {
      await phone.goto(`${base}/`);
      await phone.waitForSelector('.node[data-id="a"]', { timeout: 8000 });
      await phone.$eval('.node[data-id="a"]', e => e.setAttribute('data-phase', 'run'));
      const states = () => phone.evaluate(() => [...new Set(document.getElementById('left').getAnimations({ subtree: true }).filter(a => a instanceof CSSAnimation).map(a => a.playState))]);   // 过渡（悬停变色这类）一下就完，不算
      const settle = async want => { let got; for (let i = 0; i < 60; i++) { got = await states(); if (JSON.stringify(got) === JSON.stringify(want)) break; await phone.waitForTimeout(50); } return got; };
      await phone.evaluate(() => { document.body.dataset.pane = 'mid'; });
      assert.deepEqual(await settle(['paused']), ['paused'], '停在对话栏：左栏动画暂停');
      await phone.evaluate(() => { document.body.dataset.pane = 'left'; });
      assert.deepEqual(await settle(['running']), ['running'], '滑到左栏：动画走起来');
      // 手机上流光照走，图标点了也不动
      const icon = await phone.evaluate(() => { const row = document.querySelector('.node[data-id="a"]'), home = document.querySelector('.home'); for (const e of [row, home]) e.classList.add('picked'); return { row: getComputedStyle(row, '::before').animationName, icons: [row.querySelector('[data-motion]'), home.querySelector('.lhead img')].map(e => getComputedStyle(e).animationName) }; });
      assert.deepEqual(icon, { row: 'runmove', icons: ['none', 'none'] });
    } finally { await phone.close(); }
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
