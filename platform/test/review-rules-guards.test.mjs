// 审核补齐的 13 项规矩守卫测试（提交档 3-5 秒内跑完，不弹窗、不碰正式版）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { createAgentHost } from '../lib/agent/host.mjs';
import { createRuns } from '../core/runs.mjs';
import { codeStamp } from '../core/dev.mjs';
import { openBrowser, phonePage } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.dirname(plat);

const browser = await openBrowser();
const ui = { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' };
test.after(() => browser?.close());

// 1 & 3 & 10 共用一个最小 CatBox 实例与无头浏览器，省去重复起服务与启浏览器开销
test('1/3/10 外壳界面守卫：右栏 ?lang= 与 postMessage lang/tone、手机三主 Tab 真触摸滑屏、弹窗 popup-close 与点外面关', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-guard-ui-'));
  const home = path.join(top, 'home');
  const dir = path.join(top, 'demo');
  await mkdir(path.join(dir, '.catbox'), { recursive: true });
  await mkdir(home, { recursive: true });
  // 右栏自包含探针页：记录首次 URL 查询参数与收到的全部 catbox postMessage
  await writeFile(path.join(dir, 'probe.html'), `<!doctype html>
<html><body><div id="probe">ok</div><script>
window.__msgs = [];
window.__search = location.search;
window.addEventListener('message', e => {
  if (e.data && e.data.catbox) window.__msgs.push(e.data);
});
</script></body></html>`);
  await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({
    id: 'demo', name: '探针项目',
    tabs: [{ id: 'probe', name: '探针', file: 'probe.html' }],
  }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'demo', dir }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    // --- 1. 右栏页 ?lang= 注入与 postMessage lang/tone ---
    // --- 10. popup-close 与点外面关 ---
    const dctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await dctx.newPage();
    try {
      await page.goto(`${base}/?lang=en`);
      await page.waitForSelector('.node[data-id="demo"] button.name');
      await page.click('.node[data-id="demo"] button.name');
      await page.waitForSelector('#views iframe[src*="probe.html"]', { timeout: 4000 });
      const probeSrc = await page.getAttribute('#views iframe[src*="probe.html"]', 'src');
      assert.match(probeSrc, /[?&]lang=en(?:&|$)/, `右栏 iframe URL 应自动注入 ?lang=en，实际：${probeSrc}`);

      const frameHandle = await page.$('#views iframe[src*="probe.html"]');
      const frame = await frameHandle.contentFrame();
      await frame.waitForSelector('#probe', { timeout: 4000 });
      await page.waitForFunction(() => {
        const f = document.querySelector('#views iframe[src*="probe.html"]');
        const msgs = f?.contentWindow?.__msgs || [];
        return msgs.some(m => m.catbox === 'lang' && m.lang === 'en') && msgs.some(m => m.catbox === 'tone');
      }, null, { timeout: 4000 });

      // 切换系统深色：外壳 dark/light media 监听触发 syncAllTones，iframe 再收到 tone: dark 与 lang: en
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForFunction(() => {
        const f = document.querySelector('#views iframe[src*="probe.html"]');
        const msgs = f?.contentWindow?.__msgs || [];
        return msgs.some(m => m.catbox === 'tone' && m.tone === 'dark');
      }, null, { timeout: 4000 });

      // 10a. 打开弹窗并通过子框 postMessage({ catbox: 'popup-close' }) 关闭
      await page.evaluate(() => {
        window.postMessage({ catbox: 'popup', title: '测试弹窗', url: '/raw/demo/probe.html' }, '*');
      });
      await page.waitForFunction(() => document.getElementById('popup')?.open === true, null, { timeout: 3000 });
      const pFrame = await (await page.$('#popup-frame')).contentFrame();
      await pFrame.waitForSelector('#probe', { timeout: 3000 });
      await pFrame.evaluate(() => window.parent.postMessage({ catbox: 'popup-close' }, '*'));
      await page.waitForFunction(() => document.getElementById('popup')?.open === false && document.getElementById('popup-frame')?.src === 'about:blank', null, { timeout: 3000 });

      // 10b. 再次打开弹窗并点击遮罩外部关闭（命中 e.target === popup）
      await page.evaluate(() => {
        window.postMessage({ catbox: 'popup', title: '测试弹窗2', url: '/raw/demo/probe.html' }, '*');
      });
      await page.waitForFunction(() => document.getElementById('popup')?.open === true, null, { timeout: 3000 });
      await page.mouse.click(4, 4);
      await page.waitForFunction(() => document.getElementById('popup')?.open === false, null, { timeout: 3000 });
    } finally {
      await dctx.close();
    }

    // --- 3. 手机三主 Tab 真触摸滑动 ---
    const mpage = await phonePage(browser);
    try {
      await mpage.goto(`${base}/`);
      await mpage.waitForSelector('.node[data-id="demo"] button.name');
      // 先停到「列表」栏（left）
      await mpage.tap('.mtop-tabs button[data-pane="left"]');
      await mpage.waitForFunction(() => document.getElementById('cols').scrollLeft < 2);
      assert.equal(await mpage.getAttribute('.mtop-tabs button[data-pane="left"]', 'aria-selected'), 'true');

      // 通过 CDP 派发真实触摸横向滑动：列表 -> 对话 -> 页面（每步间隔约一帧，避免 0ms 瞬发被高负载下的滚动手势识别器丢弃）
      const cdp = await mpage.context().newCDPSession(mpage);
      const waitFrame = ms => new Promise(r => setTimeout(r, ms));
      const touchSwipe = async (x0, x1, y = 420) => {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y, id: 1 }] });
        const steps = 8;
        for (let i = 1; i <= steps; i++) {
          const x = Math.round(x0 + ((x1 - x0) * i) / steps);
          await waitFrame(16);
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y, id: 1 }] });
        }
        await waitFrame(16);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      };

      await touchSwipe(340, 30);
      await mpage.waitForFunction(() => document.querySelector('.mtop-tabs button[data-pane="mid"]')?.getAttribute('aria-selected') === 'true' && Math.abs(document.getElementById('cols').scrollLeft - 390) < 40, null, { timeout: 3000 });
      const midLeft = await mpage.evaluate(() => document.getElementById('cols').scrollLeft);
      assert.ok(Math.abs(midLeft - 390) < 40, `左滑后应停在对话栏（scrollLeft=${midLeft}）`);

      // 等待吸附稳定后再滑到「页面」栏（right）；如果对话 iframe 拦截触摸，改滑顶部栏下方空白处或 #cols
      await mpage.waitForFunction(() => Math.abs(document.getElementById('cols').scrollLeft - 390) < 4, null, { timeout: 2000 });
      await touchSwipe(340, 30, 80);
      await mpage.waitForFunction(() => document.querySelector('.mtop-tabs button[data-pane="right"]')?.getAttribute('aria-selected') === 'true' && Math.abs(document.getElementById('cols').scrollLeft - 780) < 40, null, { timeout: 3000 });
      const rightLeft = await mpage.evaluate(() => document.getElementById('cols').scrollLeft);
      assert.ok(Math.abs(rightLeft - 780) < 40, `再左滑后应停在页面栏（scrollLeft=${rightLeft}）`);
    } finally {
      await mpage.context().close();
    }
  } finally {
    box.server.closeAllConnections?.();
    box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// 2 & 9 & 11 共用一个干净 CatBox 实例：Origin: null 拒绝、/api/talk/* 旧名兼容与守卫、events-storm 只读接口补全
test('2/9/11 服务端接口守卫：Origin: null 403、/api/talk/* 旧名兼容与守卫、只读 GET 接口补全不发 SSE 事件', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-guard-api-'));
  const home = path.join(top, 'home');
  const dir = path.join(top, 'chat');
  await mkdir(path.join(dir, '.catbox'), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id: 'x', name: '测试对话' }));
  await writeFile(path.join(dir, '.catbox', 'todos.json'), JSON.stringify({ items: [{ id: 't1', text: '一件事', status: 'open' }] }));
  // m：只用来在事件流里打记号的那段对话
  const mark = path.join(top, 'mark');
  await mkdir(path.join(mark, '.catbox'), { recursive: true });
  await writeFile(path.join(mark, '.catbox', 'chat.json'), JSON.stringify({ id: 'm', name: '记号' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'x', dir }, { id: 'm', dir: mark }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    // --- 2. Origin: null 拒绝 ---
    const nullOrigin = await fetch(`${base}/api/tree/pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Catbox': '1', Origin: 'null' },
      body: JSON.stringify({ id: 'x', on: true }),
    });
    assert.equal(nullOrigin.status, 403, 'POST 带 Origin: null 必须被 403 拒绝');
    assert.match(await nullOrigin.text(), /来源不对/);

    const evilOrigin = await fetch(`${base}/api/tree/pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Catbox': '1', Origin: 'https://evil.example' },
      body: JSON.stringify({ id: 'x', on: true }),
    });
    assert.equal(evilOrigin.status, 403, 'POST 带外域 Origin 必须被 403 拒绝');

    // --- 9. /api/talk/* 旧名兼容与路由守卫 ---
    const [rTalk, rChat] = await Promise.all([
      fetch(`${base}/api/talk/resolve?id=x`).then(r => r.json()),
      fetch(`${base}/api/chat/resolve?id=x`).then(r => r.json()),
    ]);
    assert.deepEqual(rTalk, rChat, '/api/talk/resolve 应与 /api/chat/resolve 返回一致');

    const iconTalk = await fetch(`${base}/api/talk/icon?id=x`, { redirect: 'manual' });
    const iconChat = await fetch(`${base}/api/chat/icon?id=x`, { redirect: 'manual' });
    assert.equal(iconTalk.status, 302);
    assert.equal(iconTalk.headers.get('location'), iconChat.headers.get('location'), '/api/talk/icon 应与 /api/chat/icon 跳转一致');

    const [lTalk, lChat] = await Promise.all([
      fetch(`${base}/api/talk/list`).then(r => r.json()),
      fetch(`${base}/api/chat/list`).then(r => r.json()),
    ]);
    assert.deepEqual(lTalk, lChat, '/api/talk/list 应与 /api/chat/list 返回一致');

    const seenNoHdr = await fetch(`${base}/api/talk/seen`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'x', at: 1 }),
    });
    assert.equal(seenNoHdr.status, 403, 'POST /api/talk/seen 缺 X-Catbox 必须被 403 拒绝');

    const seenOk = await fetch(`${base}/api/talk/seen`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: 'x', at: 12345 }),
    });
    assert.equal(seenOk.status, 200);
    assert.equal((await seenOk.json()).seenAt, 12345);

    // --- 11. events-storm 只读 GET 接口补全 ---
    const ac = new AbortController(), seen = [];
    const es = await fetch(`${base}/api/events`, { signal: ac.signal });
    let opened; const ready = new Promise(r => { opened = r; });
    let marked = false;
    void (async () => {
      const dec = new TextDecoder();
      try {
        for await (const c of es.body) {
          opened();
          for (const m of dec.decode(c).matchAll(/event: (\S+)\ndata: (.*)/g)) {
            if (marked) break;
            if (m[1] === 'todos' && JSON.parse(m[2]).id === 'm') marked = true;
            else if (m[1] !== 'commits') seen.push(m[1]);
          }
        }
      } catch { /* 关闭 */ }
    })();
    await ready;   // 连上了（服务先回一句 ": ok"）
    const extraReads = [
      '/api/chat/icon?id=x', '/api/chat/resolve?id=x',
      '/api/chat/read?id=x&limit=5', '/api/chat/older?id=x',
      '/api/compat', '/api/context?id=x', '/api/android/update', '/api/dev/test-tier', '/api/dev/push-history', '/api/dev/todos?id=x',
      '/api/dev/dbs?id=x', '/api/dev/logs?id=x',
      '/api/files?id=x',
      '/api/trash', '/api/skills', '/api/skills/slash?id=x',
      '/api/skills/about?id=x',
    ];
    for (const u of extraReads) await fetch(base + u).then(r => r.arrayBuffer()).catch(() => null);
    // 记号：给记号对话加一条待办（发 todos { id: 'm' }，之后加待办自己的 tree 不算）。事件按顺序送，记号到了，读接口要是发了事件一定已在它前头
    await fetch(`${base}/api/dev/todos`, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'm', from: 'm', action: 'add', text: '记号' }) });
    for (const end = Date.now() + 10000; !marked;) { if (Date.now() > end) assert.fail('等不到记号事件'); await new Promise(r => setTimeout(r, 20)); }
    ac.abort();
    assert.deepEqual(seen, [], `补全的只读 GET 接口发了 SSE 事件：${seen.join('、')}`);
  } finally {
    box.server.closeAllConnections?.();
    box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// 4. worktree-done 停试用版 / 收进程 / 删分支 / 冲突不合
test('4. worktree-done：冲突不合不删、正常合回并收工作树进程与删分支、含停试用版守卫', async () => {
  // 源码守卫：停的是这份工作树自己的试用版（端口各套不同，问它自己），不按写死的端口找
  const wdSrc = await readFile(path.join(plat, 'bin', 'worktree-done.mjs'), 'utf8');
  assert.match(wdSrc, /\[staging, 'info'\][\s\S]{0,400}staging\.sh[\s\S]{0,60}'stop'/);
  assert.doesNotMatch(wdSrc, /451[01]/);

  const top = await mkdtemp(path.join(tmpdir(), 'catbox-wt-guard-'));
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  let stray = null;
  try {
    // 搭一个隔离的临时 git 仓库，并把 worktree-done.mjs 拷到 tmp/platform/bin/（软链 core/ 与 lib/）
    git(top, 'init', '-b', 'main');
    git(top, 'config', 'user.name', 'Test');
    git(top, 'config', 'user.email', 'test@example.com');
    mkdirSync(path.join(top, 'platform', 'bin'), { recursive: true });
    writeFileSync(path.join(top, 'platform', 'bin', 'worktree-done.mjs'), wdSrc);
    symlinkSync(path.join(plat, 'core'), path.join(top, 'platform', 'core'));
    symlinkSync(path.join(plat, 'lib'), path.join(top, 'platform', 'lib'));
    writeFileSync(path.join(top, '.gitignore'), 'platform/\n.worktrees/\n');
    writeFileSync(path.join(top, 'note.txt'), 'line1\n');
    git(top, 'add', '.gitignore', 'note.txt');
    git(top, 'commit', '-m', 'init');

    const wtScript = path.join(top, 'platform', 'bin', 'worktree-done.mjs');

    // 4a. 冲突场景：main 与 wt-conflict 改同一行 → 不合、不删工作树与分支、rebase 已中止
    const wtConflict = path.join(top, '.worktrees', 'wt-conflict');
    git(top, 'worktree', 'add', wtConflict, '-b', 'wt-conflict');
    writeFileSync(path.join(wtConflict, 'note.txt'), 'branch-change\n');
    git(wtConflict, 'commit', '-am', 'branch edit');
    writeFileSync(path.join(top, 'note.txt'), 'main-change\n');
    git(top, 'commit', '-am', 'main edit');
    const mainBefore = git(top, 'rev-parse', 'HEAD');

    const rConflict = spawnSync(process.execPath, [wtScript, 'wt-conflict', '--no-test'], { encoding: 'utf8' });
    assert.notEqual(rConflict.status, 0, '冲突时 worktree-done 应返回非 0');
    assert.match(rConflict.stderr, /冲突/, '冲突时应给出明确冲突提示');
    assert.equal(git(top, 'rev-parse', 'HEAD'), mainBefore, '冲突时不该推进 main');
    assert.ok(existsSync(wtConflict), '冲突时不该删工作树');
    assert.ok(git(top, 'branch', '--list', 'wt-conflict').includes('wt-conflict'), '冲突时不该删分支');
    const rebaseMerge = path.resolve(wtConflict, git(wtConflict, 'rev-parse', '--git-path', 'rebase-merge'));
    assert.equal(existsSync(rebaseMerge), false, '冲突后应已中止 rebase');
    // 清理冲突工作树
    git(top, 'worktree', 'remove', '--force', wtConflict);
    git(top, 'branch', '-D', 'wt-conflict');

    // 4b. 正常合回 + 收工作树里的孤立进程 + 删工作树与分支
    const wtOk = path.join(top, '.worktrees', 'wt-ok');
    git(top, 'worktree', 'add', wtOk, '-b', 'wt-ok');
    writeFileSync(path.join(wtOk, 'ok.txt'), 'done\n');
    git(wtOk, 'add', 'ok.txt');
    git(wtOk, 'commit', '-m', 'add ok');
    // Windows 读不到别的进程的当前目录，只能凭命令行里的路径认：那边让它的命令行带上工作树路径（开发服务起的时候本来就带）
    stray = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)', ...(process.platform === 'win32' ? [wtOk] : [])], { cwd: wtOk, detached: true, stdio: 'ignore' });
    const strayExited = new Promise(r => stray.once('exit', () => r(true)));
    const strayPid = stray.pid;
    stray.unref();

    await execFileAsync(process.execPath, [wtScript, 'wt-ok', '--no-test']);
    assert.equal(existsSync(path.join(top, 'ok.txt')), true, '改动应已合回 main');
    assert.equal(existsSync(wtOk), false, '正常合回后应删掉工作树');
    assert.equal(git(top, 'branch', '--list', 'wt-ok'), '', '正常合回后应删掉分支');
    const reaped = await Promise.race([strayExited, new Promise(r => setTimeout(() => r(false), 1000))]);
    assert.equal(reaped, true, `工作树里的残留进程 ${strayPid} 应已被收掉`);
    stray = null;
  } finally {
    if (stray?.pid) { try { process.kill(stray.pid, 'SIGKILL'); } catch { /* ignore */ } }
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// 5. 中断恢复排着的几句与一天以上不接
test('5. 中断恢复：shutdown 保留排着的几句进 interrupted.json，超过 24 小时不再续接', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-int-guard-'));
  const prompts = [];
  const fakeDrivers = {
    fake: (opts, emit) => ({
      id: () => 'nat-fake',
      start: async () => {
        if (opts.prompt) prompts.push(opts.prompt);
      },
      send: async () => {
        // 保持在 run 状态（不发 turn idle），让后续消息进队列
        emit({ t: 'turn', phase: 'run' });
      },
      history: async () => [],
      stop: () => {},
      close: () => {},
    }),
  };
  try {
    const host1 = createAgentHost({ runtimeDir: top, drivers: fakeDrivers });
    const s = await host1.open('c1', { cwd: top, spec: { agent: 'fake' } });
    await s.send('第一句正在跑');
    await s.send('排着的第二句');
    await s.send('排着的第三句');
    const interrupted = host1.shutdown('测试重启中断');
    assert.deepEqual(interrupted, ['c1']);

    const saved = JSON.parse(readFileSync(path.join(top, 'interrupted.json'), 'utf8'));
    assert.ok(saved.c1, 'interrupted.json 应记录被打断的会话');
    assert.equal(saved.c1.go, '排着的第二句\n\n排着的第三句', '应按原顺序保留排着没发的几句');

    // 再写入一条超过 24 小时的过期中断记录
    saved.stale = { text: '昨天的中断', at: Date.now() - 25 * 3600e3, go: '过期不该续接的话' };
    writeFileSync(path.join(top, 'interrupted.json'), JSON.stringify(saved));

    const host2 = createAgentHost({ runtimeDir: top, drivers: fakeDrivers });
    assert.deepEqual(host2.pendingInterrupted(), ['c1'], 'pendingInterrupted 应只返回 24 小时内的中断，过滤过期记录');

    // 打开过期会话：不应把过期的 go 当作 prompt 续接
    await host2.open('stale', { cwd: top, spec: { agent: 'fake' } });
    assert.deepEqual(prompts, [], '超过 24 小时的中断打开时绝不自动续接');

    // 打开未过期会话：应把排着的几句作为 prompt 续接
    await host2.open('c1', { cwd: top, spec: { agent: 'fake' } });
    assert.deepEqual(prompts, ['排着的第二句\n\n排着的第三句'], '24 小时内的中断打开时应自动续接排着的几句');
    host2.closeAll();
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// 6. chat-migrate --write / --undo
test('6. chat-migrate：--write 补齐 chat.json 并迁移旧 talk.json，--undo 原样回退', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-migrate-guard-'));
  const fakeHome = path.join(top, 'home');
  const dirA = path.join(top, 'a'), dirB = path.join(top, 'b');
  await mkdir(path.join(dirA, '.catbox'), { recursive: true });
  await mkdir(path.join(dirB, '.catbox'), { recursive: true });
  await mkdir(fakeHome, { recursive: true });
  // dirA 缺 chat.json；dirB 有旧 talk.json
  const oldTalkRaw = JSON.stringify({ id: 'b', name: '旧项目', template: 'trip' });
  await writeFile(path.join(dirB, '.catbox', 'talk.json'), oldTalkRaw);

  const srv = http.createServer((req, res) => {
    if (req.url === '/api/tree') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        nodes: [
          { id: 'catbox', dir: top },
          { id: 'a', template: 'life', dir: dirA },
          { id: 'b', template: 'trip', dir: dirB },
        ],
      }));
    }
    res.writeHead(404); res.end();
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const api = `http://127.0.0.1:${srv.address().port}`;
  const script = path.join(plat, 'bin', 'chat-migrate.mjs');
  const env = { ...process.env, CATBOX_HOME: fakeHome };
  try {
    // 空跑不写文件
    await execFileAsync(process.execPath, [script, '--api', api], { env });
    assert.equal(existsSync(path.join(dirA, '.catbox', 'chat.json')), false, '空跑不应写入 chat.json');

    // --write 真正写入并迁移 talk.json
    await execFileAsync(process.execPath, [script, '--write', '--api', api], { env });
    const chatA = JSON.parse(readFileSync(path.join(dirA, '.catbox', 'chat.json'), 'utf8'));
    const chatB = JSON.parse(readFileSync(path.join(dirB, '.catbox', 'chat.json'), 'utf8'));
    assert.deepEqual(chatA, { id: 'a', template: 'life' });
    assert.deepEqual(chatB, { id: 'b', name: '旧项目', template: 'trip' });
    assert.equal(existsSync(path.join(dirB, '.catbox', 'talk.json')), false, '--write 应删除已迁移的旧 talk.json');
    assert.equal(existsSync(path.join(fakeHome, 'chat-migrate.json')), true, '--write 应写出回退记录');

    // --undo 原样回退
    await execFileAsync(process.execPath, [script, '--undo', '--api', api], { env });
    assert.equal(existsSync(path.join(dirA, '.catbox', 'chat.json')), false, '--undo 应删除新建的 chat.json');
    assert.equal(existsSync(path.join(dirB, '.catbox', 'chat.json')), false, '--undo 应删除迁出的 chat.json');
    assert.equal(readFileSync(path.join(dirB, '.catbox', 'talk.json'), 'utf8'), oldTalkRaw, '--undo 应恢复原 talk.json');
    assert.equal(existsSync(path.join(fakeHome, 'chat-migrate.json')), false, '--undo 后应清理记录文件');
  } finally {
    srv.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// 7. 模拟器 3 分钟收
test('7. 无头模拟器 3 分钟回收：有对话在忙重置计时，空闲满 3 分钟自动连同子进程收掉', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-emu-guard-'));
  let clock = 1_000_000;
  let busySet = new Set(['c1']);
  const killed = [];
  const uid = process.getuid?.() ?? -1;
  const fakeRows = [
    { pid: 40001, ppid: 1, uid, rss: 102400, etime: '05:00', cmd: '/opt/android/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd test -no-window' },
    { pid: 40002, ppid: 40001, uid, rss: 4096, etime: '05:00', cmd: 'crashpad_handler' },
  ];
  const runs = createRuns({
    home: top,
    rootDir: top,
    tree: { nodes: async () => [] },
    now: () => clock,
    busy: async () => busySet,
    rows: async () => fakeRows,
    cwds: async () => new Map([[40001, top], [40002, top]]),
    listeners: async () => new Map(),
    alive: () => false,
    kill: async pids => { killed.push(pids); },
  });
  try {
    // 有对话在忙：就算过了 5 分钟也不收
    await runs.sweep();
    clock += 5 * 60e3;
    await runs.sweep();
    assert.equal(killed.length, 0, '有对话在忙时不该收无头模拟器');

    // 对话空闲后开始计时：179 秒还不收
    busySet = new Set();
    await runs.sweep(); // 记下首次空闲时间
    clock += 179 * 1000;
    await runs.sweep();
    assert.equal(killed.length, 0, '空闲未满 3 分钟时不该收');

    // 满 180 秒（3 分钟）：收掉模拟器及其子进程
    clock += 2 * 1000;
    await runs.sweep();
    assert.deepEqual(killed, [[40001, 40002]], '空闲满 3 分钟应自动收掉无头模拟器及其子进程');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// 8. tools.mjs ensure 退出码
test('8. tools.mjs ensure：缺参数、不存在工具名、未知子命令均返回非 0 退出码与友好提示', () => {
  const script = path.join(plat, 'bin', 'tools.mjs');
  const noArg = spawnSync(process.execPath, [script, 'ensure'], { encoding: 'utf8' });
  assert.equal(noArg.status, 2, 'ensure 缺参数应退出 2');
  assert.match(noArg.stderr, /用法：/, 'ensure 缺参数应打印中文用法');

  const missing = spawnSync(process.execPath, [script, 'ensure', 'nonexistent-tool-xyz'], { encoding: 'utf8' });
  assert.equal(missing.status, 2, '不存在的工具名应退出 2');
  assert.match(missing.stderr, /清单里没有/, '不存在的工具名应给出友好提示');

  const badCmd = spawnSync(process.execPath, [script, 'unknown-subcmd'], { encoding: 'utf8' });
  assert.equal(badCmd.status, 2, '未知子命令应退出 2');
  assert.match(badCmd.stderr, /用法：/);
});

// 12. pre-push 放行判断
test('12. pre-push 钩子与放行判断：整档全过且代码指纹一致时直接放行', async t => {
  const hookFile = path.join(repoRoot, '.githooks', 'pre-push');
  if (!existsSync(path.join(repoRoot, '.githooks'))) { t.skip('导出的仓库不带私有总仓库的推送钩子'); return; }
  assert.ok(existsSync(hookFile), '.githooks/pre-push 必须存在');
  const mode = statSync(hookFile).mode;
  assert.ok((mode & 0o111) !== 0, '.githooks/pre-push 必须有可执行权限');
  const hookSrc = await readFile(hookFile, 'utf8');
  assert.match(hookSrc, /push-test\.mjs\s+--hook/, 'pre-push 钩子必须调用 push-test.mjs --hook');

  // 核对 push-test.mjs 放行条件必须同时校验非 partial、ok、平台指纹与模板指纹
  const pushSrc = await readFile(path.join(plat, 'bin', 'push-test.mjs'), 'utf8');
  assert.match(pushSrc, /!r\.partial/, 'partial 局部运行不能放行 pre-push');
  assert.match(pushSrc, /done\.stamp === stamp/, '必须核对平台代码指纹');
  assert.match(pushSrc, /\(done\.tplStamp \|\| ''\) === tplStamp/, '必须核对模板代码指纹');

  // 实测：写入与当前代码指纹完全匹配的整档通过记录，--hook 应秒级退出 0 并打印放行
  const fakeHome = await mkdtemp(path.join(tmpdir(), 'catbox-prepush-guard-'));
  try {
    const stamp = codeStamp(plat);
    const tplStamp = codeStamp(path.join(repoRoot, 'templates'));
    await writeFile(path.join(fakeHome, 'push-tests.json'), JSON.stringify({
      runs: [{ at: Date.now(), ok: true, stamp, tplStamp, pass: 3, fail: 0, skipped: 0 }],
    }));
    const r = spawnSync(process.execPath, [path.join(plat, 'bin', 'push-test.mjs'), '--hook'], {
      env: { ...process.env, CATBOX_HOME: fakeHome },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, `指纹匹配且整档全过时应直接放行：${r.stderr}`);
    assert.match(r.stdout, /放行/, '放行时应明确提示已测过放行');
  } finally {
    await rm(fakeHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// 13. 模板页守卫：页面从 template.json 和目录里自己找，每一页连同它引的脚本、样式一起逐页查
// 源码里的页面和脚本（构建产物、第三方库、测试不算）
const tplFiles = () => execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard', '--', 'templates'], { cwd: repoRoot, encoding: 'utf8' }).split('\0')
  .filter(f => /\.(html|css|js|ts|tsx|mjs)$/.test(f) && !/\/(dist|vendor|test|node_modules)\//.test(f) && existsSync(path.join(repoRoot, f)));
// 不是给人在 CatBox 里看的页面
const NOT_PAGES = {
  'templates/media/media/app/mic.html': '应用里看不见的一页，只收麦克风',
  'templates/media/media/web/wall.html': '投在直播画面上给观众看的，字是主播写的',
  'templates/media/skills/code-publish/': '发到游戏平台上的页面和片段',
  'templates/vibecut/engine/tools/preview-bench/page.html': '命令行测速用的页面',
};
function templatePages() {
  const files = tplFiles(), read = f => readFileSync(path.join(repoRoot, f), 'utf8');
  const find = (from, ref) => {
    const clean = ref.replace(/[?#].*$/, ''), near = path.posix.join(path.posix.dirname(from), clean.replace(/^\//, ''));
    for (const ext of ['', '.ts', '.tsx', '.js']) if (files.includes(near + ext)) return near + ext;
    // 服务里另起了网址的：按文件名先在自己的模板里找，再到别的模板里找
    const same = files.filter(f => path.posix.basename(f) === path.posix.basename(clean)), own = from.split('/').slice(0, 2).join('/') + '/';
    return same.find(f => f.startsWith(own)) || (clean.startsWith('/') ? same[0] : '');
  };
  return files.filter(f => f.endsWith('.html') && !Object.keys(NOT_PAGES).some(x => f.startsWith(x))).map(page => {
    const parts = new Map([[page, read(page)]]);
    for (const [f, text] of parts) {
      const refs = f.endsWith('.html') ? [...text.matchAll(/<script[^>]*\ssrc="([^"]+)"/g), ...text.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)] : [...text.matchAll(/(?:\bfrom|^\s*import)\s*['"](\.[^'"]+)['"]/gm)];
      for (const [, ref] of refs) { const hit = find(f, ref); if (hit && !parts.has(hit)) parts.set(hit, read(hit)); }
    }
    return { page, parts, text: [...parts.values()].join('\n') };
  });
}

test('13. 模板页守卫：每一页都认 ?lang= 和外壳换语言，读数据时有加载动画，不轮询 4500/api/theme', t => {
  if (!existsSync(path.join(repoRoot, 'templates', 'media'))) { t.skip('独立导出的 platform 仓库不含 templates/'); return; }
  const pages = templatePages(), names = pages.map(p => p.page), bad = [];
  // 不用转圈的页面
  const NO_WAIT = {
    'templates/life/health/empty.html': '默认空白页，没有要读的',
    'templates/trip-planner/empty.html': '默认空白页，没有要读的',
    'templates/life/health/scripts/page.html': '数据生成时就写在页面里',
    'templates/media/media/web/live.html': '只嵌着直播台，转圈由直播台自己画',
    'templates/media/media/web/mic.html': '没有要读的，接麦克风时写着「正在接麦克风」',
  };
  for (const x of [...Object.keys(NOT_PAGES), ...Object.keys(NO_WAIT)]) assert.ok(tplFiles().some(f => f.startsWith(x)), `${x} 已经没有了，从白名单去掉`);
  for (const id of readdirSync(path.join(repoRoot, 'templates'))) {
    const file = path.join(repoRoot, 'templates', id, 'template.json');
    if (!existsSync(file)) continue;
    const tpl = JSON.parse(readFileSync(file, 'utf8'));
    for (const tab of tpl.tabs || []) if (tab.empty) assert.ok(names.includes(`templates/${id}/${tab.empty}`), `${id} 的「${tab.name}」页写的 empty 没查到：${tab.empty}`);
    // 页面在别的模板的服务里（requires）的，跟着那个模板查
    if (tpl.tabs?.length && !tpl.requires) assert.ok(names.some(f => f.startsWith(`templates/${id}/`)), `${id} 有页面，一页都没查到`);
  }
  for (const { page, text } of pages) {
    if (!/\.get\(['"]lang['"]\)/.test(text)) bad.push(`${page} 没读 ?lang=`);
    if (!/catbox\s*===\s*['"]lang['"]/.test(text)) bad.push(`${page} 没听外壳换语言的 { catbox: 'lang' }`);
    // 蜂蜜色转圈：.cb-loading 或盖住整页的 .cover.wait，图用 loading.svg；也可以是页面自己画的 .cb-spinner
    if (!NO_WAIT[page] && !(/loading\.svg/.test(text) && /cb-loading|\.cover\.wait/.test(text)) && !/\.cb-spinner\s*\{/.test(text)) bad.push(`${page} 没有加载动画`);
    if (/4500\/api\/theme/.test(text)) bad.push(`${page} 写死轮询 4500/api/theme`);
  }
  assert.deepEqual(bad, []);
});

test('13b. 模板页守卫：自己画的弹层、抽屉接上外壳的返回（window.catboxPageBack，开关时报 overlay，收到 back 关掉）', t => {
  if (!existsSync(path.join(repoRoot, 'templates', 'media'))) { t.skip('独立导出的 platform 仓库不含 templates/'); return; }
  // 手机上打不开的
  const DESKTOP = {
    'templates/media/media/web/studio.html': '直播台只在电脑上（template.json 写了 mobile: false）',
    'templates/media/media/web/studio.js': '直播台只在电脑上（template.json 写了 mobile: false）',
    'templates/media/media/web/files.js': '「文件」只在电脑剪辑页（/edit）的右栏里，手机进来是 /m/edit',
    'templates/media/media/web/topbar.js': '警告卡片从顶栏点开，嵌在 CatBox 里顶栏不显示',
  };
  // 原生 dialog、popover 归 lang.js、tone.js 统一报，外壳同源的直接关，这里只找拿别的元素画的
  const DRAWN = /aria-modal|role=["'](?:alert)?dialog["']|['"]?role['"]?\s*[,:]\s*['"](?:alert)?dialog['"]|class(?:Name)?=["'][^"']*\b(?:drawer|modal|sheet)\b/;
  const found = new Set(), bad = [];
  for (const { page, parts, text } of templatePages()) for (const [f, src] of parts) {
    if (!/\.(html|js|ts|tsx|mjs)$/.test(f) || !DRAWN.test(src.replace(/<dialog\b[^>]*>/g, ''))) continue;
    found.add(f);
    if (!DESKTOP[f] && !(/catboxPageBack\b[^=\n]*=/.test(text) && /catbox: 'overlay'/.test(text) && /catbox === 'back'/.test(text))) bad.push(`${page}（${path.posix.basename(f)}）`);
  }
  assert.deepEqual(bad, []);
  assert.deepEqual(Object.keys(DESKTOP).filter(f => !found.has(f)), [], '白名单里的已经没有自己画的弹层了，去掉');
});

test('14. 样式：font 简写里不拿 inherit 当字体（「font: 14px/1.5 inherit」整条作废，字号行高都不生效）', () => {
  const bad = [];
  const out = execFileSync('git', ['ls-files', '-z', '--', 'platform', 'templates', 'skills'], { cwd: repoRoot, encoding: 'utf8' }).split('\0').filter(f => /\.(css|html|js|mjs)$/.test(f) && !f.includes('node_modules') && !f.includes('/vendor/') && f !== 'platform/test/review-rules-guards.test.mjs');
  for (const f of out) {
    const file = path.join(repoRoot, f);
    if (!existsSync(file)) continue;
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => { if (/font:\s*[\d.]+px\/[\d.]+\s+inherit\b/.test(line)) bad.push(`${f}:${i + 1}`); });
  }
  assert.deepEqual(bad, []);
});
