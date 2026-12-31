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

test('一段对话换模型不影响别的对话：切换厂商时带的是这段自己上次的模型和强度', { skip: !browser }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-agent-defaults-'));
  const roots = ['alpha', 'beta'].map(id => ({ id, dir: path.join(home, id) }));
  let ui, box, page;
  try {
    for (const { id, dir } of roots) {
      await mkdir(path.join(dir, '.catbox'), { recursive: true });
      await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id, name: id }));
    }
    const oldCodex = { model: 'model-one', effort: 'low' };
    const oldClaude = { model: 'sonnet', effort: 'low' };
    await writeFile(path.join(home, 'roots.json'), JSON.stringify(roots));
    await writeFile(path.join(home, 'chats.json'), JSON.stringify({
      alpha: { agent: 'codex', tunes: { codex: oldCodex } },
      beta: { agent: 'claude', tunes: { codex: oldCodex, claude: oldClaude } },
    }));
    await writeFile(path.join(home, 'agents.json'), JSON.stringify({
      current: 'codex', tune: { codex: oldCodex },
    }));
    await mkdir(path.join(home, 'run'));
    await writeFile(path.join(home, 'run', 'term.json'), JSON.stringify({ port: 1, token: 'test' }));
    const json = data => Response.json(data);
    box = createCatbox({
      home, selfDir: plat, catboxDir: path.join(home, 'nest'),
      agentOptions: {
        has: a => a.id === 'claude' || a.id === 'codex',
        models: async () => ({ codex: [
          { id: 'model-one', name: 'Model One', efforts: ['low', 'high'] },
          { id: 'model-two', name: 'Model Two', efforts: ['high', 'xhigh'] },
        ] }),
      },
      fetchImpl: async url => new URL(url).pathname === '/api/sessions' ? json({ sessions: [] }) : json({}),
    });
    await new Promise(resolve => box.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${box.server.address().port}`;
    ui = await chatPageServer((req, res, pathname) => {
      if (pathname === '/term/api/open') res.end(JSON.stringify({ kind: 'chat' }));
      if (pathname === '/term/api/agent/stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`);
      }
    });
    page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' });
    page.setDefaultTimeout(5000);
    await page.route('**/term/**', async route => {
      const url = new URL(route.request().url());
      const response = await route.fetch({ url: ui.base + url.pathname + url.search });
      await route.fulfill({ response });
    });
    await page.route('**/api/chat/usage?*', route => route.fulfill({ json: { windows: [], byModel: {} } }));
    await page.goto(`${base}/?lang=zh`);

    const openPicker = async (id, currentModel) => {
      await page.locator(`.node[data-id="${id}"] button.name`).click();
      const frame = page.frameLocator(`#talks iframe[src*="id=${id}"]`);
      await frame.locator('#model-btn').filter({ hasText: currentModel }).click();
      return frame;
    };
    const options = (frame, col) => frame.locator('.menu.mpicker .mp-card').first().locator('.mp-col').nth(col).locator('.mp-opt');
    const picked = (frame, col) => options(frame, col).and(frame.locator('[aria-selected="true"]'));

    const alpha = await openPicker('alpha', 'Model One');
    await options(alpha, 1).getByText('Model Two', { exact: true }).click();
    await options(alpha, 2).getByText('超高', { exact: true }).click();
    const saved = page.waitForResponse(r => r.url() === `${base}/api/chat/model` && r.request().method() === 'POST');
    await alpha.getByRole('button', { name: '确认', exact: true }).click();
    assert.equal((await saved).ok(), true);

    const beta = await openPicker('beta', 'Sonnet');
    assert.equal(await picked(beta, 1).innerText(), 'Sonnet', '打开选择器仍显示这段对话当前的模型');
    const betaModel = await fetch(`${base}/api/chat/model?id=beta`).then(r => r.json());
    assert.deepEqual([betaModel.agent, betaModel.model, betaModel.effort], ['claude', 'sonnet', 'low']);
    assert.deepEqual([betaModel.tunes.codex.model, betaModel.tunes.codex.effort], ['model-one', 'low'], '别的对话换过的不带过来');
    await box.switcher.settled('alpha');
    assert.deepEqual((await box.talks.ownTunes('alpha')).codex, { model: 'model-two', effort: 'xhigh' });

    await options(beta, 0).getByText('Codex', { exact: true }).click();
    assert.equal(await picked(beta, 1).innerText(), 'Model One');
    assert.equal(await picked(beta, 2).innerText(), '低');

    await options(beta, 0).getByText('Claude', { exact: true }).click();
    assert.equal(await picked(beta, 1).innerText(), 'Sonnet');
    assert.deepEqual((await box.talks.ownTunes('beta')).codex, oldCodex, '预览时保留原来存过的配置');
  } finally {
    // 对话页一直在重连，关页面时常有转发请求在半路：不放掉，它的报错会让整个文件算挂
    await page?.unrouteAll({ behavior: 'ignoreErrors' });
    await page?.close();
    ui?.close();
    box?.server.closeAllConnections();
    box?.server.close();
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('换模型：配置还没读到就选也照样换；晚到的旧回应不盖新的；换不成说原因、按钮放开', { skip: !browser }, async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-pick-')), dir = path.join(home, 'alpha');
  await mkdir(path.join(dir, '.catbox'), { recursive: true });
  await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id: 'alpha', name: 'alpha' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'alpha', dir }]));
  await writeFile(path.join(home, 'chats.json'), JSON.stringify({ alpha: { agent: 'claude', tunes: { claude: { model: 'sonnet', effort: 'low' } } } }));
  await mkdir(path.join(home, 'run'));
  await writeFile(path.join(home, 'run', 'term.json'), JSON.stringify({ port: 1, token: 'test' }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(home, 'nest'), agentOptions: { has: a => a.id === 'claude', models: async () => ({}) }, fetchImpl: async url => Response.json(new URL(url).pathname === '/api/sessions' ? { sessions: [] } : {}) });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const ui = await chatPageServer((req, res, p) => {
    if (p === '/term/api/open') res.end(JSON.stringify({ kind: 'chat' }));
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' });
  t.after(async () => { await page.unrouteAll({ behavior: 'ignoreErrors' }); await page.close(); ui.close(); box.server.closeAllConnections(); box.server.close(); await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  page.setDefaultTimeout(8000);
  await page.route('**/term/**', async route => { const u = new URL(route.request().url()); await route.fulfill({ response: await route.fetch({ url: ui.base + u.pathname + u.search }) }); });
  await page.route('**/api/chat/usage?*', route => route.fulfill({ json: { windows: [], byModel: {} } }));
  // get：怎么回读配置的请求；refuse：换模型回什么错
  let get = null, refuse = '';
  await page.route(u => u.pathname === '/api/chat/model', async route => {
    if (route.request().method() === 'POST') return refuse ? route.fulfill({ status: 400, json: { error: refuse } }) : route.continue();
    return get ? get(route) : route.continue();
  });
  const base = `http://127.0.0.1:${box.server.address().port}`, frame = page.frameLocator('#talks iframe[src*="id=alpha"]'), button = frame.locator('#model-btn');
  const now = async () => (await box.talks.ownTunes('alpha')).claude?.model;
  const pick = async name => {
    await button.click();
    await frame.locator('.menu.mpicker .mp-card').first().locator('.mp-col').nth(1).getByText(name, { exact: true }).click();
    const sent = page.waitForResponse(r => r.url().endsWith('/api/chat/model') && r.request().method() === 'POST');
    await frame.getByRole('button', { name: '确认', exact: true }).click();
    await sent;
  };
  await page.goto(`${base}/?lang=zh`);
  await page.locator('.node[data-id="alpha"] button.name').click();
  await button.filter({ hasText: 'Sonnet' }).waitFor();   // 对话页存下这份配置

  // 重开页面，配置一直读不到：用存着的那份选，照样发出去，按钮放开
  get = route => route.fulfill({ status: 503, body: '{}' });
  await page.reload();
  await pick('Opus');
  await box.switcher.settled('alpha'); assert.equal(await now(), 'opus');
  await page.waitForFunction(() => { const f = [...document.querySelectorAll('#talks iframe')].find(x => x.src.includes('id=alpha')); const d = f.contentDocument; return /换好了/.test(d.getElementById('switching').textContent) && !d.getElementById('model-btn').disabled; });

  // 旧的一次读卡着，换完再放它回来：不盖
  get = null;
  await page.reload();
  await button.filter({ hasText: 'Opus' }).waitFor();
  const old = Promise.withResolvers(), stuck = Promise.withResolvers(), back = Promise.withResolvers();
  get = async route => { get = null; const response = await route.fetch(); stuck.resolve(); await old.promise; await route.fulfill({ response }); back.resolve(); };
  await frame.locator('body').evaluate(() => parent.postMessage({ catbox: 'want-tune' }, '*'));
  await stuck.promise;
  await pick('Sonnet');
  await button.filter({ hasText: 'Sonnet' }).waitFor();
  old.resolve(); await back.promise;
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.match(await button.innerText(), /Sonnet/);

  // 换成功只要一个来回：后面那几个补数据的接口一直没回，也照样说换好了、放开按钮
  const slow = Promise.withResolvers(), hold = async route => { await slow.promise; await route.continue().catch(() => {}); };
  get = hold;
  for (const p of ['/api/chat/image', '/api/skills/slash']) await page.route(u => u.pathname === p, hold);
  await pick('Opus');
  await button.filter({ hasText: 'Opus' }).waitFor();
  await frame.locator('#switching').filter({ hasText: '下一句起用 Opus' }).waitFor();
  assert.equal(await button.isDisabled(), false);
  get = null; slow.resolve();
  await box.switcher.settled('alpha'); await pick('Sonnet'); await button.filter({ hasText: 'Sonnet' }).waitFor();

  // 服务端不收：说原因，回到原来的
  refuse = '没有这个模型';
  await pick('Opus');
  await page.getByText('没有这个模型').first().waitFor();
  await button.filter({ hasText: 'Sonnet' }).waitFor();

  // 没登录时名字旁边多一个「Signed out」：名字不能被挤成「Cl…」
  await page.unroute('**/api/chat/usage?*');
  await page.route('**/api/chat/usage?*', route => route.fulfill({ json: { windows: [], byModel: {}, authNeeded: true } }));
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${base}/?lang=en`);
  await page.locator('.node[data-id="alpha"] button.name').click();
  await button.click();
  const first = frame.locator('.menu.mpicker .mp-card').first().locator('.mp-col').first();
  await first.locator('.logintag').waitFor();
  const cut = await first.locator('.mp-name').evaluateAll(list => list.filter(n => n.scrollWidth > n.clientWidth).map(n => n.textContent));
  assert.deepEqual(cut, [], 'Agent 名字没有被截断');
});
