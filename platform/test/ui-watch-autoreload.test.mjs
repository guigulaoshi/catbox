import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createFiles } from '../core/files.mjs';
import { createTree } from '../core/tree.mjs';
import { createUiWatch } from '../core/ui-watch.mjs';
import { createCatbox } from '../server.mjs';
import { until } from './_until.mjs';

const platRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('ui-watch：初始无 .catbox/tabs/ 目录 → 新建与覆盖静态页产物均自动防抖触发 onChange，close() 干净停表', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-uiwatch-auto-'));
  const home = path.join(top, 'home');
  const proj = path.join(top, 'kyoto');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(proj, '.catbox'), { recursive: true });
  await writeFile(path.join(proj, '.catbox', 'chat.json'), JSON.stringify({
    id: 'kyoto',
    name: '京都赏枫',
    tabs: [{ id: 'itinerary', name: '行程', file: '.catbox/tabs/itinerary/index.html' }],
  }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'kyoto', dir: proj }]));

  const tree = createTree({ home, self: { id: 'catbox', dir: home } });
  const files = createFiles({ tree, home });
  const events = [];
  const watch = createUiWatch({ tree, files, pollMs: 60, debounceMs: 40, onChange: ev => events.push(ev) });
  // 对照：另一个照常开着的监听，它报了才说明改动本来是看得见的
  const seen = [];
  const other = createUiWatch({ tree, files, pollMs: 60, debounceMs: 40, onChange: ev => seen.push(ev) });

  try {
    const node = (await tree.nodes()).find(n => n.id === 'kyoto');
    assert.ok(node, '应加载到 kyoto 节点');
    const s0 = await watch.stampsFor(node);
    assert.equal(s0.uiStamps['行程'], undefined, '初始无产物时 uiStamps 不含该页');

    // 启动监听并建立基线
    watch.start();
    await watch.check();
    assert.equal(events.length, 0, '建立基线不应误触发 onChange');

    // 1. 从无到有新建 .catbox/tabs/itinerary/index.html（之前连 .catbox/tabs/ 都不存在）
    const tabDir = path.join(proj, '.catbox', 'tabs', 'itinerary');
    await mkdir(tabDir, { recursive: true });
    await writeFile(path.join(tabDir, 'index.html'), '<!doctype html><html><body>v1</body></html>');

    await until(() => events.length >= 1, '从无到有新建静态页产物后自动触发 onChange');
    const s1 = await watch.stampsFor(node);
    assert.ok(s1.uiStamps['行程'] > 0, '新建产物后 uiStamps 应大于 0');

    // 2. 覆盖更新已有静态页产物（即便落在极短时间窗内）→ 再次防抖触发且时间戳递增
    const beforeCount = events.length;
    await writeFile(path.join(tabDir, 'index.html'), '<!doctype html><html><body>v2-updated-content</body></html>');
    await until(() => events.length > beforeCount, '覆盖更新已有静态页产物后再次自动触发 onChange');
    const s2 = await watch.stampsFor(node);
    assert.ok(s2.uiStamps['行程'] > s1.uiStamps['行程'], '覆盖更新后 uiStamps 应严格递增');

    // 3. close() 后彻底停止监听（pollTimer / debounceTimer 均已清理，active() 为 false）
    assert.equal(watch.active(), true);
    watch.close();
    assert.equal(watch.active(), false);
    const afterClose = events.length;
    other.start();
    await other.check();
    // 对照连着报两回改动：关掉的那个要是还在看，早该报过第一回了
    for (const body of ['v3-after-close', 'v4-after-close-longer']) {
      const had = seen.length;
      await writeFile(path.join(tabDir, 'index.html'), `<!doctype html><html><body>${body}</body></html>`);
      await until(() => seen.length > had, '对照的监听看到改动');
    }
    assert.equal(events.length, afterClose, 'close() 后不应再触发 onChange');
  } finally {
    watch.close();
    other.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('server SSE：连上 /api/events 后新建静态页产物自动推送 tree 事件并刷新 uiStamps', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-uiwatch-sse-'));
  const home = path.join(top, 'home');
  const proj = path.join(top, 'trip-sse');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(proj, '.catbox'), { recursive: true });
  await writeFile(path.join(proj, '.catbox', 'chat.json'), JSON.stringify({
    id: 'tripsse',
    name: '行程自动刷新',
    tabs: [{ id: 'itinerary', name: '行程', file: '.catbox/tabs/itinerary/index.html' }],
  }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'tripsse', dir: proj }]));

  const box = createCatbox({ home, selfDir: platRoot, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const ac = new AbortController();
  let treeEvents = 0;

  try {
    const sse = await fetch(`${base}/api/events`, { signal: ac.signal });
    assert.equal(sse.status, 200);
    const reader = sse.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const pump = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const frames = buf.split('\n\n');
          buf = frames.pop() || '';
          for (const f of frames) {
            if (/^event:\s*tree$/m.test(f)) treeEvents++;
          }
        }
      } catch { /* abort 正常结束 */ }
    })();

    // 等 SSE 建立且 uiWatch 基线就绪
    await until(() => box.uiWatch.active(), '连上 SSE 后开始监听');
    await box.uiWatch.check();
    const before = treeEvents;

    // 磁盘上新建 .catbox/tabs/itinerary/index.html（不调 /api/ui/reload）
    const tabDir = path.join(proj, '.catbox', 'tabs', 'itinerary');
    await mkdir(tabDir, { recursive: true });
    await writeFile(path.join(tabDir, 'index.html'), '<!doctype html><html><body>ready</body></html>');

    await until(() => treeEvents > before, '新建静态页产物后 SSE 自动推送 tree 事件');

    const treeRes = await fetch(`${base}/api/tree`).then(r => r.json());
    const node = treeRes.nodes.find(n => n.id === 'tripsse');
    assert.ok(node?.uiStamps?.['行程'] > 0, '推送 tree 后 /api/tree 应带非零 uiStamps');

    ac.abort();
    await pump;
  } finally {
    ac.abort();
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('uiWatch.check() 复用已查好的 node 传给 files.inside，不引发 O(N²) 的 tree.find 重扫', async () => {
  const { createUiWatch } = await import('../core/ui-watch.mjs');
  const { createFiles } = await import('../core/files.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-uiwatch-on-'));
  try {
    const dirs = [];
    for (let i = 0; i < 6; i++) {
      const d = path.join(top, `p${i}`);
      await mkdir(path.join(d, '.catbox', 'tabs', 'home'), { recursive: true });
      await writeFile(path.join(d, 'icon.svg'), '<svg/>');
      await writeFile(path.join(d, '.catbox', 'tabs', 'home', 'index.html'), '<html/>');
      dirs.push({ id: `p${i}`, name: `p${i}`, dir: d, icon: `/raw/p${i}/icon.svg`, tabs: [{ id: 'home', name: '首页', url: `/raw/p${i}/.catbox/tabs/home/index.html` }] });
    }
    let nodesCalls = 0, findCalls = 0;
    const tree = {
      nodes: async () => { nodesCalls++; return dirs; },
      find: async id => { findCalls++; return dirs.find(n => n.id === id) || null; },
    };
    const files = createFiles({ tree });
    const uiWatch = createUiWatch({ tree, files });
    await uiWatch.check();
    assert.equal(nodesCalls, 1, 'check() 只应调用 1 次 tree.nodes()');
    assert.equal(findCalls, 0, 'check() 传入 node 给 files.inside，不应再调用 tree.find()');
    await uiWatch.stampsFor(dirs[0]);
    assert.equal(findCalls, 0, 'stampsFor(node) 传入 node，不应再调用 tree.find()');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
