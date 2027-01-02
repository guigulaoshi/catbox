// 模板声明 offline.tab 时，离线写稿与合稿在指定页签原位接管，不额外插入「写稿 / 合稿」页签，合完自动切回原页
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright';

async function setup() {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-offline-tab-'));
  const home = path.join(top, 'home'), chats = path.join(top, 'chats'), tpl = path.join(top, 'templates', 'scripted');
  for (const d of [home, chats, tpl]) await mkdir(d, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  await writeFile(path.join(tpl, 'empty.html'), '<!doctype html><html><body><div id="orig">原生稿子页</div></body></html>');
  await writeFile(path.join(tpl, 'template.json'), JSON.stringify({
    name: '有稿子的模板',
    tabs: [
      { id: 'edit', name: '剪辑', file: 'edit.html', empty: 'empty.html' },
      { id: 'recorder', name: '稿子', file: 'script.html', empty: 'empty.html' },
    ],
    offline: {
      tab: 'recorder',
      docs: [{ path: '稿.txt', name: '文案' }],
    },
  }));
  const box = createCatbox({
    home,
    selfDir: plat,
    chatsDir: chats,
    catboxDir: path.join(chats, '猫窝'),
    templatesDir: path.dirname(tpl),
    agentOptions: { models: async () => ({}) },
  });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const port = box.server.address().port;
  return { top, box, base: `http://127.0.0.1:${port}` };
}

test('tree.mjs 按 offline.tab 标记 writeHost，且只标在匹配页签上', async () => {
  const { top, box } = await setup();
  try {
    const id = await box.tree.add({ name: '样片', template: 'scripted' });
    const n = (await box.tree.nodes()).find(x => x.id === id);
    const edit = n.tabs.find(t => t.id === 'edit');
    const rec = n.tabs.find(t => t.id === 'recorder');
    assert.equal(edit.writeHost, undefined);
    assert.equal(rec.writeHost, true);
  } finally {
    box.server.closeAllConnections?.();
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('有合稿冲突时在「稿子」页签原位接管，不另插写稿/合稿页签，合完后切回原页', { timeout: 60000, skip }, async () => {
  const { top, box, base } = await setup();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const page = await ctx.newPage();
  try {
    const id = await box.tree.add({ name: '样片', template: 'scripted' });
    const other = await box.tree.add({ name: '别的对话', template: 'scripted' });
    const dir = (await box.tree.find(id)).dir;
    await writeFile(path.join(dir, 'script.html'), '<!doctype html><html><body><div id="orig">原生稿子页</div></body></html>');
    await writeFile(path.join(dir, 'edit.html'), '<!doctype html><html><body><div id="edit">剪辑页</div></body></html>');
    const OLD = '第一句。第二句。第三句。';
    await writeFile(path.join(dir, '稿.txt'), OLD.replace('第二句。', '电脑改的第二句。'));

    await page.goto(base);
    await page.waitForSelector(`.node[data-id="${id}"] button.name`);
    await page.click(`.node[data-id="${id}"] button.name`);
    await page.click('#tabs [data-tkey="ui:稿子"]');

    // 正常在线：显示原生稿子页，无 write 页签，无 data-merge
    const origFrame = await (await page.waitForSelector('#views > iframe:not([data-off])')).contentFrame();
    await origFrame.waitForSelector('#orig');
    const tabsBefore = await page.$$eval('#tabs button', bs => bs.map(b => ({ key: b.dataset.tkey, label: b.textContent.trim(), merge: b.hasAttribute('data-merge') })));
    assert.deepEqual(tabsBefore, [
      { key: 'ui:剪辑', label: '剪辑', merge: false },
      { key: 'ui:稿子', label: '稿子', merge: false },
      { key: 'settings', label: '系统', merge: false },
    ]);

    // 通过 /api/sync/push 制造一个真实合稿冲突（两边都改过）
    const node = await box.tree.find(id);
    const baseHash = createHash('sha256').update(OLD).digest('hex');
    const pushRes = await fetch(`${base}/api/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
      body: JSON.stringify({
        proto: 1,
        ops: [{
          opId: 'c-conflict-1',
          type: 'doc.put',
          chat: { id, uid: node.uid },
          path: '稿.txt',
          base: { hash: baseHash, text: OLD },
          text: OLD.replace('第三句。', '离线改的第三句。'),
        }],
      }),
    });
    assert.equal(pushRes.status, 200);
    const pushJson = await pushRes.json();
    assert.equal(pushJson.results?.[0]?.status, 'conflict');

    // 等待冲突同步到前端：仍只有 3 个页签（不额外插写稿/合稿），「稿子」带 data-merge 且保留麦克风图标
    await page.waitForSelector('#tabs [data-tkey="ui:稿子"][data-merge]', { timeout: 15000 });
    const tabsConflict = await page.$$eval('#tabs button', bs => bs.map(b => ({
      key: b.dataset.tkey,
      label: b.textContent.trim(),
      merge: b.hasAttribute('data-merge'),
      hasMic: b.innerHTML.includes('M5 10a7 7 0 0 0 14 0'),
    })));
    assert.deepEqual(tabsConflict, [
      { key: 'ui:剪辑', label: '剪辑', merge: false, hasMic: false },
      { key: 'ui:稿子', label: '稿子', merge: true, hasMic: true },
      { key: 'settings', label: '系统', merge: false, hasMic: false },
    ]);

    // 「稿子」页签原位加载了合稿界面（goFrame 走 location.replace，检查实际 iframe 地址）
    await page.waitForFunction(() => {
      const f = document.querySelector('#views > iframe:not([data-off])');
      return !!f && f.src.includes('tabs/write/');
    }, { timeout: 15000 });
    const writeFrame = await (await page.$('#views > iframe:not([data-off])')).contentFrame();
    await writeFrame.waitForSelector('mark.client');
    assert.equal(await writeFrame.textContent('mark.server'), '电脑改的第二句。');
    assert.equal(await writeFrame.textContent('mark.client'), '离线改的第三句。');

    // 回归 1：接管态下收到树变更（触发 syncUiStamps），不会把 iframe 刷回原生稿子页或死循环重载
    await page.evaluate(() => {
      const f = document.querySelector('#views > iframe:not([data-off])');
      window.__reloadCount = 0;
      f.addEventListener('load', () => { window.__reloadCount++; });
    });
    const extra = await box.tree.add({ name: '触发树更新', template: 'scripted' });
    await page.waitForSelector(`.node[data-id="${extra}"]`, { timeout: 15000 });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const afterTree = await page.evaluate(() => {
      const f = document.querySelector('#views > iframe:not([data-off])');
      return { reloads: window.__reloadCount, src: f?.src || '' };
    });
    assert.equal(afterTree.reloads, 0, '树更新时接管态 iframe 不应被 syncUiStamps 误重载');
    assert.ok(afterTree.src.includes('tabs/write/'), '树更新后仍停留在合稿页');

    // 在合稿界面点采用（解决冲突）
    await writeFrame.click('text=采用合并稿');
    await page.waitForSelector(`.node[data-id="${id}"] .tag.sync`, { state: 'detached', timeout: 15000 });

    // 切到别的对话清空 writeHold 再切回：「稿子」去掉 data-merge，并自动切回原生稿子页
    await page.click(`.node[data-id="${other}"] button.name`);
    await page.click(`.node[data-id="${id}"] button.name`);
    await page.waitForSelector('#tabs [data-tkey="ui:稿子"]:not([data-merge])', { timeout: 15000 });
    await page.waitForFunction(() => {
      const f = document.querySelector('#views > iframe:not([data-off])');
      return !!f && f.src.includes('script.html');
    }, { timeout: 15000 });
    const backFrame = await (await page.$('#views > iframe:not([data-off])')).contentFrame();
    await backFrame.waitForSelector('#orig');
  } finally {
    await ctx.close();
    box.server.closeAllConnections?.();
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('在线在 offline.tab 模板页经 catboxOutbox 存稿时，不会误切到 tabs/write/ 刷新页面', { timeout: 60000, skip }, async () => {
  const { top, box, base } = await setup();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
  const page = await ctx.newPage();
  try {
    const id = await box.tree.add({ name: '在线写稿', template: 'scripted' });
    const node = await box.tree.find(id);
    await writeFile(path.join(node.dir, 'script.html'), '<!doctype html><html><body><div id="orig">原生稿子页</div></body></html>');
    await writeFile(path.join(node.dir, 'edit.html'), '<!doctype html><html><body><div id="edit">剪辑页</div></body></html>');
    await writeFile(path.join(node.dir, '稿.txt'), '原始稿子。');

    // 用门闸精准扣住 /api/sync/push，确认推送中（d.text !== d.base.text / d.sent）和推送完成后都不误切页
    let onPush, releasePush;
    const pushArrived = new Promise(r => { onPush = r; });
    const pushGate = new Promise(r => { releasePush = r; });
    await page.route('**/api/sync/push', async route => {
      onPush();
      await pushGate;
      await route.continue();
    });

    await page.goto(base);
    await page.waitForSelector(`.node[data-id="${id}"] button.name`);
    await page.waitForFunction(i => (window.catboxOutbox?.docs(window.catboxOutbox.uidOf(i)) || []).length === 1, id, { timeout: 15000 });
    await page.click(`.node[data-id="${id}"] button.name`);
    await page.click('#tabs [data-tkey="ui:稿子"]');
    const origFrame = await (await page.waitForSelector('#views > iframe:not([data-off])')).contentFrame();
    await origFrame.waitForSelector('#orig');

    await page.evaluate(() => {
      const f = document.querySelector('#views > iframe:not([data-off])');
      window.__onlineReloads = 0;
      f.addEventListener('load', () => { window.__onlineReloads++; });
    });

    // 模拟模板页（如 mobile-audio.js）在线经 catboxOutbox 存稿
    const saved = await page.evaluate(async ({ uid, id }) => {
      const docs = window.catboxOutbox.docs(uid);
      await window.catboxOutbox.edit({ uid, id, path: docs[0].path }, '在线新改的稿子。');
      return window.catboxOutbox.docs(uid)[0];
    }, { uid: node.uid, id });
    assert.equal(saved.text, '在线新改的稿子。');

    // 推送进行中：原生稿子页不应被切走或刷新
    await pushArrived;
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const mid = await page.evaluate(() => {
      const f = document.querySelector('#views > iframe:not([data-off])');
      return { reloads: window.__onlineReloads, src: f?.src || '' };
    });
    assert.equal(mid.reloads, 0, '在线经 catboxOutbox 推送期间不应刷新或切走原生稿子页');
    assert.ok(mid.src.includes('script.html'), '推送期间仍保持在原生稿子页');

    // 放行推送并等推送落地后，仍保持原生稿子页不刷新
    releasePush();
    await page.waitForFunction(() => window.catboxOutbox.waiting().length === 0, { timeout: 15000 });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const state = await page.evaluate(() => {
      const f = document.querySelector('#views > iframe:not([data-off])');
      return { reloads: window.__onlineReloads, src: f?.src || '' };
    });
    assert.equal(state.reloads, 0, '推送完成后也不应刷新或切走原生稿子页');
    assert.ok(state.src.includes('script.html'), '推送完成后仍保持在原生稿子页');
  } finally {
    await ctx.close();
    box.server.closeAllConnections?.();
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
