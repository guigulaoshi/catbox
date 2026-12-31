// 无痕对话不在这台设备上留痕：说过的话、草稿、离线记录、模型选择都不进 localStorage，以前存下的也清掉；草稿只留到这次关掉为止
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';
import { aliasOf } from '../core/phone-notify.mjs';

const browser = await openBrowser(), ui = { skip: browser ? false : '这台机器没装 Playwright' };
test.after(() => browser?.close());
const traces = id => Object.entries(localStorage).filter(([k, v]) => k.includes(id) || v.includes(id)).map(([k]) => k);
const oldChat = id => {
  if (localStorage.seeded) return;
  localStorage.seeded = '1';
  for (const k of ['catbox-said:', 'catbox-items:', 'catbox.tune.']) localStorage.setItem(k + id, '[]');
  localStorage.setItem(`catbox-draft:${id}`, JSON.stringify({ text: '没发的话', at: 1 }));
  localStorage.setItem('catbox-items', JSON.stringify([`catbox-items:${id}`]));
};
const oldShell = id => {
  if (localStorage.seeded) return;
  localStorage.seeded = '1';
  for (const k of ['catbox-said:', 'catbox-items:', 'catbox.tune.', 'catbox.tab.', 'catbox.set.', 'catbox.todoSeen.', 'catbox-proj-dev-tab:']) localStorage.setItem(k + id, '"x"');
  localStorage.setItem(`catbox-draft:${id}`, JSON.stringify({ text: '没发的话', at: 1 }));
  localStorage.setItem('catbox-items', JSON.stringify([`catbox-items:${id}`, 'catbox-items:aa']));
  localStorage.setItem('catbox.pick', JSON.stringify(id));
  localStorage.setItem('catbox.lastView', JSON.stringify({ pick: id, pane: 'mid', full: false, at: Date.now() }));
  localStorage.setItem('catbox.seenDone', JSON.stringify({ [id]: 123, aa: 456 }));
  localStorage.setItem('catbox.closed', JSON.stringify([id, 'aa']));
  localStorage.setItem('catbox.lastTpl', JSON.stringify({ '': 'blank', [id]: 'blank', aa: 'blank' }));
  localStorage.setItem('catbox-sched-fold', JSON.stringify({ [id]: 1, aa: 1 }));
};

test('无痕对话页：旧的清掉、草稿放回来，发一句、再打一句，localStorage 里什么都没有；重新载入草稿还在', ui, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', text: '在', at: 1 }], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage();
  try {
    await page.addInitScript(`(${oldChat})('zzhid')`);
    const url = `${srv.base}/term/chat?id=zzhid&hidden=1`;
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById('cover').hidden);
    assert.equal(await page.inputValue('#text'), '没发的话');
    await page.evaluate(() => postMessage({ catbox: 'tune', models: [{ agent: 'claude', model: 'm', name: 'M' }], tunes: {}, agent: 'claude', model: 'm', effort: '' }, '*'));
    await page.fill('#text', '悄悄话');
    const sent = page.waitForResponse(r => r.url().includes('/term/api/agent/send'));
    await page.click('#go'); await sent;
    await page.fill('#text', '又一句');
    await page.waitForFunction(() => /又一句/.test(sessionStorage.getItem('catbox-draft:zzhid') || ''));
    assert.deepEqual(await page.evaluate(`(${traces})('zzhid')`), []);
    await page.reload();
    await page.waitForFunction(() => document.getElementById('text').value === '又一句');
    // 不是无痕的照旧存
    await page.goto(`${srv.base}/term/chat?id=zzopen`);
    await page.fill('#text', '草稿');
    await page.waitForFunction(() => /草稿/.test(localStorage.getItem('catbox-draft:zzopen') || ''));
  } finally { await page.close(); srv.close(); }
});

test('外壳：左栏里有无痕对话，以前按它的编号存下的话、草稿、记录、页签和聚合键一并清掉', ui, async () => {
  const b = await shellBox([{ id: 'zzhid', name: '悄悄', hidden: true }, { id: 'aa', name: '甲' }]), page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  try {
    await page.addInitScript(`(${oldShell})('zzhid')`);
    await page.goto(b.base);
    await page.waitForSelector('.node[data-id="zzhid"]', { state: 'attached' });
    assert.deepEqual(await page.evaluate(`(${traces})('zzhid')`), []);
    assert.match(await page.evaluate(() => sessionStorage.getItem('catbox-draft:zzhid')), /没发的话/);
    // 同名聚合对象里其他正常对话和根级模板记忆未被误删
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('catbox.lastTpl'))['']), 'blank');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('catbox.seenDone')).aa), 456);
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('catbox.closed'))), ['aa']);
    assert.equal(await page.evaluate(() => localStorage.getItem('catbox-sched-fold')), null, '不再用的键整个清掉');
  } finally { await page.close(); await b.close(); }
});

test('外壳：无痕对话选中、切页签/设置/任务/开发子页、进出全屏与彻底删除全程零 localStorage 残留', ui, async () => {
  const b = await shellBox([
    { id: 'zzhid', name: '悄悄', hidden: true, tabs: [{ name: '概览', url: '/raw/catbox/tabs/context/index.html?id=zzhid' }] },
    { id: 'aa', name: '甲' },
  ]);
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  try {
    await page.goto(b.base);
    await page.waitForSelector('.node[data-id="aa"]');
    await page.click('.node[data-id="aa"]');
    await page.waitForFunction(() => localStorage.getItem('catbox.pick') === '"aa"');

    // 选中无痕对话：不覆写 catbox.pick，不写任何含 zzhid 的键
    await page.click('.node[data-id="zzhid"]');
    await page.waitForSelector('.node[data-id="zzhid"][aria-current="true"]');
    assert.equal(await page.evaluate(() => localStorage.getItem('catbox.pick')), '"aa"');
    assert.deepEqual(await page.evaluate(`(${traces})('zzhid')`), []);

    // 切右栏页签（系统 -> 任务 -> 开发 -> 开发内子页 -> 文档）与进出全屏
    const curSet = '.view.settings:not([data-off])';
    await page.click('#tabs [data-tkey="settings"]');
    await page.waitForSelector(`${curSet} .setnav [data-skey="todo"]`);
    await page.click(`${curSet} .setnav [data-skey="todo"]`);
    await page.click(`${curSet} .setnav [data-skey="dev"]`);
    const devFrame = page.frameLocator(`${curSet} iframe[src*="tabs/dev/index.html?id=zzhid&hidden=1"]`);
    await devFrame.locator('#subtabs button[data-tab="procs"]').click();
    await page.click(`${curSet} .setnav [data-skey="about"]`);
    await page.click('#desk-full');
    await page.waitForSelector('#full-exit:not([hidden])');
    await page.click('#full-exit');
    await page.waitForSelector('#full-exit[hidden]', { state: 'attached' });
    assert.deepEqual(await page.evaluate(`(${traces})('zzhid')`), []);

    // 切走再切回：当前会话内仍记住右栏系统子页，且 localStorage 仍无痕迹
    await page.click('.node[data-id="aa"]');
    await page.waitForSelector('.node[data-id="aa"][aria-current="true"]');
    await page.click('.node[data-id="zzhid"]');
    await page.waitForSelector('.node[data-id="zzhid"][aria-current="true"]');
    await page.waitForSelector('.view.settings:not([data-off]) .setnav [data-skey="about"][aria-current="page"]');
    assert.deepEqual(await page.evaluate(`(${traces})('zzhid')`), []);

    // 彻底删除无痕对话：localStorage 与 sessionStorage 均 0 残留
    await page.evaluate(() => sessionStorage.setItem('catbox-draft:zzhid', JSON.stringify({ text: '临时草稿', at: 1 })));
    await page.click('.node[data-id="zzhid"]', { button: 'right' });
    await page.waitForSelector('#drop');
    await page.click('#drop');
    await page.waitForSelector('#notice-yes');
    await page.click('#notice-yes');
    await page.waitForSelector('.node[data-id="zzhid"]', { state: 'detached' });
    assert.deepEqual(await page.evaluate(`(${traces})('zzhid')`), []);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('catbox-draft:zzhid')), null);
  } finally { await page.close(); await b.close(); }
});

test('外壳：已消失的对话编号在启动定时清理时彻底清除所有按编号键与聚合键残留', ui, async () => {
  const b = await shellBox([{ id: 'aa', name: '甲' }]), page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  try {
    await page.addInitScript(`(${oldShell})('zzgone')`);
    await page.goto(b.base);
    await page.waitForSelector('.node[data-id="aa"]');
    assert.deepEqual(await page.evaluate(`(${traces})('zzgone')`), []);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('catbox.lastTpl'))['']), 'blank');
  } finally { await page.close(); await b.close(); }
});

test('外壳：左栏清单里已经没有的对话，这台设备上存的草稿、离线记录、模型选择清掉，还在的和别的键不动', ui, async () => {
  const b = await shellBox([{ id: 'trip', name: '旅行' }]), page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  try {
    await page.goto(`${b.base}/raw/catbox/tabs/trash/index.html`);
    await page.evaluate(() => {
      for (const id of ['trip', 'catbox', 'gone', 'trip.gone']) {
        localStorage.setItem(`catbox-draft:${id}`, JSON.stringify({ text: `${id} 的草稿` }));
        localStorage.setItem(`catbox-said:${id}`, JSON.stringify([`${id} 发过的`]));
        localStorage.setItem(`catbox-items:${id}`, '[]');
        localStorage.setItem(`catbox.tune.${id}`, '{}');
      }
      localStorage.setItem('catbox-other', 'x');
    });
    await page.goto(`${b.base}/`);
    await page.waitForSelector('.node[data-id="trip"]');
    await page.waitForFunction(() => !localStorage.getItem('catbox-draft:gone'));
    const left = await page.evaluate(() => Object.keys(localStorage).filter(k => /^catbox(-draft:|-said:|-items:|\.tune\.)/.test(k)).sort());
    assert.deepEqual(left, ['catbox-draft:catbox', 'catbox-draft:trip', 'catbox-items:catbox', 'catbox-items:trip', 'catbox-said:catbox', 'catbox-said:trip', 'catbox.tune.catbox', 'catbox.tune.trip']);
    assert.equal(await page.evaluate(() => localStorage.getItem('catbox-other')), 'x', '别的不动');
  } finally { await page.close(); await b.close(); }
});

test('藏起无痕对话的手机点「无痕对话」通知：打开的就是那一段，左栏仍旧藏着、不记在设备上；没了的那段不乱开', ui, async () => {
  const b = await shellBox([{ id: 'zzhid', name: '悄悄', hidden: true }, { id: 'aa', name: '甲' }]), page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    await page.addInitScript(() => localStorage.setItem('catbox.showHidden', 'false'));
    await page.goto(b.base);
    await page.waitForFunction(id => window.catboxOpenChat?.(id), aliasOf('zzhid'));
    await page.waitForFunction(() => document.body.dataset.pane === 'mid' && [...document.querySelectorAll('iframe[src*="id=zzhid"]')].some(f => !f.hasAttribute('data-off')));
    const row = () => page.locator('#tree .node[data-id="zzhid"]').count();
    assert.equal(await row(), 0, '左栏不露');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    assert.equal(await page.evaluate(id => window.catboxOpenChat(id), aliasOf('gone')), false);
    assert.equal(await row(), 0);
    assert.deepEqual(await page.evaluate(`(${traces})('zzhid')`), []);
    assert.match(await page.evaluate(() => document.cookie), /catbox_nohidden=1/);
  } finally { await page.close(); await b.close?.(); }
});
