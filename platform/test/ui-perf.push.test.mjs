// 外壳省不省电：手机尺寸、左栏好几段在忙时，量几秒内主线程花的 CPU 时间、样式重算次数和左栏取了几次。
// 手机发热的根子是这几样：每帧重画整块背景的流光、看不见的栏照样在动、隔一会儿就取一次整份左栏。数超了上限就挂。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser({ own: true });
test.after(() => browser?.close());

const SECONDS = 5;
// 上限：卡在改坏以前的数和现在的数中间（每秒毫秒 CPU、每秒样式重算次数）。
// 以前：看着左栏全部进程 1500 左右（光带每帧重画背景、名字裁背景），挪成只变字色后 500–800（光带还是挪背景位置、每帧重画），
// 停在对话栏主线程 33、重算 60（看不见照样动），10 秒取左栏 8 次（1.5 秒一轮询）；
// 现在：光带只在显卡上平移，看着左栏全部进程 100 以内，停在对话栏 0，没变不取
const LIMIT = {
  left: { all: 300, cpu: 120 },    // 看着左栏：光带只平移、名字只变字色
  mid: { all: 25, cpu: 10, styles: 15 },   // 停在对话栏：左栏的动画全停
  trees: 1,                        // 左栏没变就不取（变了由事件叫，兜底 30 秒一次）
};

test('省电：手机上左栏好几段在忙，CPU、样式重算、左栏取的次数都在上限以内；停在对话栏时左栏不耗', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-perf-'));
  const home = path.join(top, 'home');
  const chat = async (dir, j) => { await mkdir(path.join(dir, '.catbox'), { recursive: true }); await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify(j)); };
  const roots = [];
  for (let i = 0; i < 6; i++) {
    const dir = path.join(top, `c${i}`);
    await chat(dir, { id: `c${i}`, name: `第${i}段很长的对话名字` });
    for (let k = 0; k < 3; k++) await chat(path.join(dir, `k${k}`), { id: `k${k}`, name: `下级${k}` });
    roots.push({ id: `c${i}`, dir });
  }
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify(roots));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  try {
    // 一半前台在干活、一半只在后台忙
    let trees = 0;
    await page.route(u => u.pathname === '/api/tree', async r => {
      trees++;
      const res = await r.fetch(), j = await res.json();
      for (const n of j.nodes || []) { const m = /^c(\d)(?:\.k(\d))?$/.exec(n.id); if (m) { if ((+m[1] + +(m[2] || 0)) % 2) n.bg = true; else n.phase = 'run'; } }
      await r.fulfill({ response: res, json: j });
    });
    await page.route('**/term/**', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><p>对话</p>' }));
    await page.goto(`${base}/`);
    await page.waitForSelector('.node[data-id="c0"][data-phase="run"]', { timeout: 8000 });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    // 主线程的数加上整个浏览器各进程（含画图的 GPU 进程）的 CPU：光带每帧重画背景花在光栅化上，主线程的数看不出来
    const whole = await browser.newBrowserCDPSession();
    const procCpu = async () => (await whole.send('SystemInfo.getProcessInfo')).processInfo.reduce((t, p) => t + p.cpuTime, 0);
    const metrics = async () => ({ ...Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value])), all: await procCpu() });
    const measure = async () => {
      // 切栏的滑动翻完、刚起的一次性动画都走完（一直转的光带那种不算）再量
      await page.waitForFunction(() => { const p = document.body.dataset.pane; return Math.abs(document.getElementById(p).getBoundingClientRect().left - document.getElementById('cols').getBoundingClientRect().left) < 1 && document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity); });
      const a = await metrics(), t0 = trees;
      await page.waitForTimeout(SECONDS * 1000);
      const b = await metrics();
      return { all: Math.round((b.all - a.all) * 1000 / SECONDS), cpu: Math.round((b.TaskDuration - a.TaskDuration) * 1000 / SECONDS), styles: Math.round((b.RecalcStyleCount - a.RecalcStyleCount) / SECONDS), trees: trees - t0 };
    };
    const show = async pane => { await page.evaluate(p => document.querySelector(`#mtop .mtop-tabs button[data-pane="${p}"]`)?.click(), pane); await page.waitForFunction(p => document.body.dataset.pane === p, pane); };
    await show('left');
    const left = await measure();
    await show('mid');
    const mid = await measure();
    const say = `看着左栏 每秒 ${left.cpu} 毫秒主线程（全部进程 ${left.all}）、${left.styles} 次样式重算；停在对话栏 每秒 ${mid.cpu} 毫秒（全部 ${mid.all}）、${mid.styles} 次；${SECONDS * 2} 秒里取了 ${left.trees + mid.trees} 次左栏`;
    console.log(say);
    assert.ok(left.all <= LIMIT.left.all && left.cpu <= LIMIT.left.cpu, `看着左栏太费：${say}`);
    assert.ok(mid.all <= LIMIT.mid.all && mid.cpu <= LIMIT.mid.cpu && mid.styles <= LIMIT.mid.styles, `停在对话栏左栏还在耗：${say}`);
    assert.ok(left.trees + mid.trees <= LIMIT.trees, `左栏没变还在一直取：${say}`);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// 「有新版本」「离线」能挂几个小时：它们的动画只动几下，停了就一帧不画（一直动的话手机整夜按屏幕最高帧率重画）
test('省电：手机上有新版本、离线的提示只动几下就停，不一直重画', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const css = await readFile(path.join(plat, 'web', 'shell.css'), 'utf8');
    await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width"><style>${css}</style><button id="b" class="mtop-refresh"><svg class="reficon"></svg><svg class="officon"></svg></button>`);
    for (const state of ['dirty', 'offline']) {
      const forever = await page.evaluate(c => {
        document.getElementById('b').className = `mtop-refresh ${c}`;
        const all = document.getAnimations();
        return { total: all.length, endless: all.filter(a => a.effect.getTiming().iterations === Infinity).map(a => a.animationName) };
      }, state);
      assert.ok(forever.total >= 1, `${state} 没有任何提示动画`);
      assert.deepEqual(forever.endless, [], `${state} 的动画一直不停`);
    }
  } finally { await page.close(); }
});
