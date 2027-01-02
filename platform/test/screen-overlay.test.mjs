// 屏幕占用提示浮窗（app/screen-overlay.mjs）与 screen 独享资源锁单元测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { lockResources } from '../core/lock-resources.mjs';
import { until } from './_until.mjs';
import { overlayBounds, overlayCopy, overlayHtml, pickScreenHolder, startScreenOverlay } from '../app/screen-overlay.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('screen-overlay：纯函数解析锁持有者、右上角定位与中英文 HTML 转义', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-screen-res-'));
  try {
    const res = await lockResources({ home: top, adb: async () => [] });
    assert.ok(res.some(r => r.name === 'screen' && r.label === '电脑屏幕'), '独享资源清单包含电脑屏幕 screen');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }

  assert.equal(pickScreenHolder({ locks: [{ name: 'chrome', holder: { chat: 'a', what: 'x' } }] }), null);
  const h = pickScreenHolder({ locks: [{ name: 'screen', holder: { chat: 'media', what: '上传视频', since: 123 } }] });
  assert.deepEqual(h, { chat: 'media', what: '上传视频', since: 123 });

  const b = overlayBounds({ x: 0, y: 25, width: 1512, height: 957 });
  assert.equal(b.x, 1512 - b.width - 16);
  assert.equal(b.y, 25 + 16);
  assert.ok(b.width > 200 && b.height >= 48);

  const zh = overlayCopy(h, { chatName: '自媒体', lang: 'zh' });
  assert.equal(zh.title, '请勿操作键鼠');
  assert.match(zh.detail, /自媒体.*上传视频/);

  const en = overlayCopy(h, { chatName: 'Creator', lang: 'en' });
  assert.match(en.title, /Hands off/);
  assert.match(en.detail, /Creator.*上传视频/);

  const html = overlayHtml({ chat: 'a', what: '<script>alert(1)</script>' }, { chatName: '测试<猫>' });
  assert.ok(!html.includes('<script>alert(1)</script>'), 'HTML 内容已转义');
  assert.ok(html.includes('&lt;script&gt;'));
});

test('screen-overlay：监听真实主服务 screen 锁 SSE，占锁自动不抢焦点显示、放锁自动隐藏', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-screen-ov-'));
  const home = path.join(top, 'home');
  const demoDir = path.join(top, 'demo');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(demoDir, '.catbox'), { recursive: true });
  await writeFile(path.join(demoDir, '.catbox', 'chat.json'), JSON.stringify({ id: 'demo', name: '示例对话' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'demo', dir: demoDir }]));

  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}/`;

  // 构造假 Electron BrowserWindow & screen，核对不抢焦点、鼠标穿透、始终置顶与显隐生命周期
  const instances = [];
  class FakeBrowserWindow {
    constructor(opts) {
      this.opts = opts;
      this.visible = false;
      this.destroyed = false;
      this.ignoreMouse = null;
      this.alwaysOnTop = null;
      this.allWorkspaces = false;
      this.lastUrl = '';
      this.showInactiveCount = 0;
      this.hideCount = 0;
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height };
      instances.push(this);
    }
    setIgnoreMouseEvents(flag, opts) { this.ignoreMouse = { flag, opts }; }
    setAlwaysOnTop(flag, level) { this.alwaysOnTop = { flag, level }; }
    setVisibleOnAllWorkspaces(flag, opts) { this.allWorkspaces = { flag, opts }; }
    setBounds(b) { this.bounds = b; }
    async loadURL(u) { this.lastUrl = u; }
    showInactive() { this.visible = true; this.showInactiveCount++; }
    show() { this.visible = true; }
    hide() { this.visible = false; this.hideCount++; }
    isVisible() { return this.visible; }
    getBounds() { return this.bounds; }
    isFullScreen() { return false; }
    isDestroyed() { return this.destroyed; }
    on() {}
    destroy() { this.destroyed = true; this.visible = false; }
  }
  const fakeScreen = {
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 875 } }),
    on() {},
    removeListener() {},
  };

  const ctl = startScreenOverlay({ home: base, BrowserWindow: FakeBrowserWindow, screen: fakeScreen, headless: false, isRemote: () => false });
  try {
    await ctl.sync();
    assert.equal(instances.length, 0, '无 screen 锁时不创建浮窗');

    // 1. 申请 screen 锁 -> 经 SSE 自动拉起不抢焦点、鼠标穿透浮窗
    const takeRes = await fetch(`${base}api/locks/take`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
      body: JSON.stringify({ name: 'screen', chat: 'demo', what: '点击发布按钮', hold: true }),
    });
    assert.equal(takeRes.status, 200);
    await until(() => instances[0]?.visible, '浮窗亮出来');

    assert.equal(instances.length, 1);
    const w = instances[0];
    assert.equal(w.visible, true, '占锁后浮窗自动显示');
    assert.equal(w.showInactiveCount, 1, '使用 showInactive 不抢前台焦点');
    assert.equal(w.opts.focusable, false, '浮窗不可聚焦');
    assert.equal(w.opts.fullscreenable, false, '不可全屏：主窗口全屏时不被系统一起拉成整屏');
    assert.deepEqual([w.opts.maxWidth, w.opts.maxHeight], [344, 68]);
    assert.equal(w.opts.skipTaskbar, true, '不占任务栏/程序坞');
    assert.equal(w.opts.type, process.platform === 'darwin' ? 'panel' : undefined, 'macOS 浮窗使用 panel，避免干扰主应用窗口层级');
    assert.equal(w.ignoreMouse?.flag, true, '浮窗鼠标穿透，不挡点击');
    assert.equal(w.alwaysOnTop?.flag, true, '浮窗始终置顶');
    assert.deepEqual(w.allWorkspaces, process.platform === 'darwin' ? { flag: true, opts: { visibleOnFullScreen: true, skipTransformProcessType: true } } : false, 'macOS 必须传 skipTransformProcessType: true，禁止把主应用降级为 Accessory 导致全屏菜单栏/Dock 卡死');
    const decoded = decodeURIComponent(w.lastUrl);
    assert.match(decoded, /请勿操作键鼠/);
    assert.match(decoded, /示例对话/);
    assert.match(decoded, /点击发布按钮/);

    // 2. 释放 screen 锁 -> 经 SSE 自动隐藏浮窗
    const giveRes = await fetch(`${base}api/locks/give`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
      body: JSON.stringify({ name: 'screen', chat: 'demo', hold: true }),
    });
    assert.equal(giveRes.status, 200);
    await until(() => !w.visible, '浮窗收起');
    assert.equal(w.visible, false, '放锁后浮窗自动隐藏');
  } finally {
    ctl.stop();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('screen-overlay：放锁后旧的一次回得晚不再把浮窗亮出来；正在退出不新开窗口', async t => {
  const made = [];
  class Win {
    constructor() { made.push(this); this.visible = false; }
    on() {} setIgnoreMouseEvents() {} setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} setBounds() {} destroy() {} getBounds() { return { width: 344, height: 68 }; } isFullScreen() { return false; }
    isDestroyed() { return false; } isVisible() { return this.visible; }
    showInactive() { this.visible = true; } hide() { this.visible = false; }
    async loadURL() {}
  }
  const screen = { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 800 } }), on() {}, removeListener() {} };
  const held = { locks: [{ name: 'screen', holder: { chat: '', what: 'x' } }] };
  let answers = [], calls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (!String(url).endsWith('api/locks')) return { ok: false };
    calls++;
    const body = await answers.shift();
    return { ok: true, json: async () => body };
  });
  // 轮询定时器是假的、事件订阅连不上：问几次全由这里叫
  const start = () => startScreenOverlay({ home: 'http://x/', BrowserWindow: Win, screen });
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });

  const slow = Promise.withResolvers();
  answers = [slow.promise, { locks: [] }, { locks: [] }];
  const ov = start();                  // 起来就问一次（慢的那次，锁还占着）
  const second = ov.sync();            // 这时锁已经放了
  slow.resolve(held);
  await second;
  assert.equal(made.at(-1)?.visible ?? false, false);
  ov.stop();

  const late = Promise.withResolvers();
  answers = [late.promise];
  made.length = 0;
  const ov2 = start();
  const run = ov2.sync();
  ov2.stop();
  late.resolve(held);
  await run;
  assert.equal(made.length, 0);
});

test('screen-overlay：被系统拉成整屏就当场收掉，不再重开；大小正常的不动', async t => {
  const made = [];
  let grow = null;
  class Win {
    constructor(o) { made.push(this); this.size = { width: o.width, height: o.height }; this.on_ = {}; this.visible = this.gone = this.full = false; }
    on(e, f) { this.on_[e] = f; } setIgnoreMouseEvents() {} setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} setBounds() {}
    destroy() { this.gone = true; } isDestroyed() { return this.gone; } isVisible() { return this.visible; } hide() { this.visible = false; }
    getBounds() { return this.size; } isFullScreen() { return this.full; }
    showInactive() { this.visible = true; grow?.(this); }
    async loadURL() {}
  }
  const screen = { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1050 } }), on() {}, removeListener() {} };
  t.mock.method(globalThis, 'fetch', async url => (String(url).endsWith('api/locks') ? { ok: true, json: async () => ({ locks: [{ name: 'screen', holder: { chat: '', what: 'x' } }] }) } : { ok: false }));
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const big = w => { w.size = { width: 1920, height: 1080 }; w.full = true; };
  for (const mode of ['immediate', 'fullscreen', 'resize']) {   // 一亮就拉大；亮了以后全屏；非全屏被 resize 拉大
    made.length = 0; grow = mode === 'immediate' ? big : null;
    const logs = [], ov = startScreenOverlay({ home: 'http://x/', BrowserWindow: Win, screen, log: m => logs.push(m) });
    await ov.sync();
    if (mode === 'fullscreen') { assert.equal(made[0].gone, false, '大小正常的留着'); big(made[0]); made[0].on_['enter-full-screen'](); }
    if (mode === 'resize') { assert.equal(made[0].gone, false, '大小正常的留着'); made[0].size = { width: 900, height: 600 }; made[0].full = false; made[0].on_.resize(); }
    await ov.sync();
    assert.deepEqual([made.length, made[0].gone, logs.length], [1, true, 1]);
    ov.stop();
  }
});
