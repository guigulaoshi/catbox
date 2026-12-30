// 新建对话框：模板按亲疏排（空白最前 → 专属这个上级的 → 哪都能放的），每项带图标；挂在别的上级下的不出现。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8"/></svg>';

test('新建对话框：空白最前，再是专属这个上级的（suggests 先），最后是通用的；每项有图标', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-newchat-'));
  const home = path.join(top, 'home'), tpls = path.join(top, 'templates'), media = path.join(top, 'media');
  const t = { media: { name: '自媒体', suggests: ['vibecut'], childrenIn: 'videos' }, vibecut: { name: '剪辑', requires: ['media', 'vibecut'] }, live: { name: '直播', requires: 'media', limit: 1 }, life: { name: '生活' }, trip: { name: '旅游' }, kid: { name: '小孩学习', requires: 'life' } };
  for (const [id, cfg] of Object.entries(t)) {
    await mkdir(path.join(tpls, id), { recursive: true });
    await writeFile(path.join(tpls, id, 'template.json'), JSON.stringify({ ...cfg, icon: 'icon.svg', tabs: [{ id: 'a', name: '页面', url: 'http://127.0.0.1:1/' }] }));
    await writeFile(path.join(tpls, id, 'icon.svg'), ICON);
  }
  await mkdir(path.join(media, '.catbox'), { recursive: true });
  await writeFile(path.join(media, '.catbox', 'chat.json'), JSON.stringify({ id: 'media', name: '自媒体', template: 'media' }));
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'media', dir: media }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: tpls, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.click('.addroot');
    await page.waitForSelector('#ask[open]:not(:has(.cb-loading))');
    assert.equal(await page.$eval('#ask-in', s => s.value), '', '点底部「+ 新对话」默认放在最上层，不跟着当前选中的子对话');
    await page.selectOption('#ask-in', 'media');
    await page.click('#ask-tpl-btn');
    const got = await page.$$eval('#ask-tpl-list > *', els => els.map(e => (e.classList.contains('tplsep') ? '|' : e.querySelector('.tplname').textContent)));
    assert.deepEqual(got, ['空白对话', '|', '剪辑', '直播', '|', '旅游', '生活', '自媒体']);
    assert.equal(await page.$$eval('#ask-tpl-list .tplopt img', els => els.length), 5, '模板都带图标');
    await page.click('#ask-tpl-list .tplopt[data-id="live"]');
    assert.equal(await page.$eval('#ask-skill', s => s.value), 'live');
    assert.ok((await page.textContent('#ask-tpl-btn')).includes('直播'));
    assert.ok(await page.$eval('#ask-tpl-list', l => l.hidden), '选完收起');
    // 首次新建默认空白对话（不自动选中 suggests）；选了模板新建后，下次默认上次选的；再选空白新建后，下次又默认空白
    await page.click('#ask-no');
    await page.click('.addroot');
    await page.waitForSelector('#ask[open]:not(:has(.cb-loading))');
    assert.equal(await page.$eval('#ask-in', s => s.value), '', '点底部「+ 新对话」默认放在最上层，不跟着当前选中的子对话');
    await page.selectOption('#ask-in', 'media');
    assert.equal(await page.$eval('#ask-skill', s => s.value), '', '首次新建默认是空白对话');
    await page.click('#ask-tpl-btn');
    await page.click('#ask-tpl-list .tplopt[data-id="vibecut"]');
    await page.fill('#ask-name', '第一期');
    await page.click('#ask-yes');
    await page.waitForFunction(() => !document.getElementById('ask').open);
    // requires 写一组：剪辑下面还能再建剪辑，排在专属这一组；直播只认自媒体，不出现
    await page.waitForSelector('.node[data-id="media.第一期"]', { state: 'attached' });
    await page.click('.addroot');
    await page.waitForSelector('#ask[open]:not(:has(.cb-loading))');
    await page.selectOption('#ask-in', 'media.第一期');
    await page.click('#ask-tpl-btn');
    assert.deepEqual(await page.$$eval('#ask-tpl-list > *', els => els.map(e => (e.classList.contains('tplsep') ? '|' : e.querySelector('.tplname').textContent))), ['空白对话', '|', '剪辑', '|', '旅游', '生活', '自媒体']);
    await page.click('#ask-no');
    await page.click('.addroot');
    await page.waitForSelector('#ask[open]:not(:has(.cb-loading))');
    assert.equal(await page.$eval('#ask-in', s => s.value), '', '点底部「+ 新对话」默认放在最上层，不跟着当前选中的子对话');
    await page.selectOption('#ask-in', 'media');
    assert.equal(await page.$eval('#ask-skill', s => s.value), 'vibecut', '下次新建默认是上次选的模板');
    await page.click('#ask-tpl-btn');
    await page.click('#ask-tpl-list .tplopt[data-id=""]');
    await page.fill('#ask-name', '随手记');
    await page.click('#ask-yes');
    await page.waitForFunction(() => !document.getElementById('ask').open);
    await page.click('.addroot');
    await page.waitForSelector('#ask[open]:not(:has(.cb-loading))');
    assert.equal(await page.$eval('#ask-in', s => s.value), '', '点底部「+ 新对话」默认放在最上层，不跟着当前选中的子对话');
    await page.selectOption('#ask-in', 'media');
    assert.equal(await page.$eval('#ask-skill', s => s.value), '', '上次选了空白，下次默认回到空白');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('新建对话框：名字先填好「新对话」（英文界面 New chat），同一层有了往后编号，改过就不替换', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-newname-'));
  const home = path.join(top, 'home'), media = path.join(top, 'media');
  const chat = async (dir, j) => { await mkdir(path.join(dir, '.catbox'), { recursive: true }); await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify(j)); };
  await chat(media, { id: 'media', name: '自媒体' });
  await chat(path.join(media, 'a'), { id: 'a', name: '新对话' });
  await chat(path.join(media, 'b'), { id: 'b', name: 'New chat' });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'media', dir: media }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}/`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const open = async () => { await page.click('.addroot'); await page.waitForSelector('#ask[open]:not(:has(.cb-loading))'); };
  const nameNow = () => page.$eval('#ask-name', i => [i.value, i.selectionStart === 0 && i.selectionEnd === i.value.length]);
  try {
    await page.goto(base);
    await page.waitForSelector('.node[data-id="media"]');
    await open();
    await page.selectOption('#ask-in', '');
    assert.equal((await nameNow())[0], '新对话');
    await page.selectOption('#ask-in', 'media');
    assert.equal((await nameNow())[0], '新对话 2', '这一层已经有「新对话」：往后编号');
    assert.equal(await page.isDisabled('#ask-yes'), false, '不用填名字就能点好');
    await page.fill('#ask-name', '去日本');
    await page.selectOption('#ask-in', '');
    assert.equal((await nameNow())[0], '去日本', '改过的名字不替换');
    await page.click('#ask-no');
    await open();
    assert.equal((await nameNow())[1], true, '打开时整段选中，直接打字就换掉');
    await page.click('#ask-no');
    await page.goto(`${base}?lang=en`);
    await page.waitForSelector('.node[data-id="media"]');
    await open();
    await page.selectOption('#ask-in', 'media');
    assert.equal((await nameNow())[0], 'New chat 2', '英文界面用 New chat');
    // 预览的目录名跟服务端建出来的一样：Windows 不收的字符换成 -，头尾的点和空格去掉
    await page.fill('#ask-name', ' .a:b*c?"<>|d. ');
    await page.waitForFunction(() => document.getElementById('ask-dir').textContent.replace(/\\/g, '/').endsWith('/a-b-c-----d')); // Windows 上路径用 \
    // 路径太长放不下（手机、目录深）：省掉前面，最后要建的那一层露着
    await page.fill('#ask-name', '尾巴要露出来');
    await page.waitForFunction(() => document.getElementById('ask-dir').textContent.endsWith('尾巴要露出来'));
    const tail = await page.$eval('#ask-dir', b => {
      const t = b.querySelector('bdi')?.firstChild || b.firstChild, r = document.createRange(), box = b.getBoundingClientRect();
      r.setStart(t, t.length - 1); r.setEnd(t, t.length); const last = r.getBoundingClientRect();
      r.setStart(t, 0); r.setEnd(t, 1); const first = r.getBoundingClientRect();
      return { overflow: b.scrollWidth > b.clientWidth || first.left < box.left, lastIn: last.right <= box.right + 1 && last.left >= box.left };
    });
    assert.ok(tail.overflow, `测试的路径要够长：${JSON.stringify(tail)}`);
    assert.ok(tail.lastIn, `最后一层露着：${JSON.stringify(tail)}`);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('新建对话框：模板还没读完就勾了「无痕模式」，读完还勾着、照无痕建', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-newchat-hid-'));
  const home = path.join(top, 'home'), chats = path.join(top, 'chats');
  await mkdir(home, { recursive: true });
  await mkdir(chats, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }).then(r => r.json());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  let release; const held = new Promise(r => { release = r; });
  await page.route('**/api/templates', async r => { await held; await r.continue(); });
  try {
    await page.goto(base);
    await page.click('.addroot');
    await page.waitForSelector('#ask[open] .cb-loading');
    await page.fill('#ask-name', '私密');
    await page.check('#ask-hidden');
    release();
    await page.waitForSelector('#ask[open] #ask-yes:not([disabled])');
    assert.equal(await page.isChecked('#ask-hidden'), true, '读完模板不把勾清掉');
    const req = page.waitForRequest('**/api/tree/add');
    await page.click('#ask-yes');
    assert.equal((await req).postDataJSON().hidden, true);
    await page.waitForSelector('.node.is-hidden');
  } finally {
    release();
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('新建时模板没读到：说一声、能重试，空白对话照样能建；重试读到了就列出来', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const b = await shellBox([{ id: 'aa', name: '甲' }]), page = await browser.newPage();
  let bad = true;
  await page.route('**/api/templates', r => (bad ? r.fulfill({ status: 500, json: {} }) : r.fulfill({ json: { templates: [{ id: 'film', name: '片子' }] } })));
  try {
    await page.goto(b.base);
    await page.click('.addroot');
    await page.waitForSelector('#ask .tplfail');
    assert.equal(await page.isDisabled('#ask-yes'), false);
    await page.click('#ask-no');
    assert.equal(await page.$$eval('.tplfail', l => l.length), 0, '关了不留着');
    await page.click('.addroot');
    await page.fill('#ask-name', '我起的名');
    await page.click('#ask .tplfail button');
    await page.waitForFunction(() => { const x = document.querySelector('#ask .tplfail button'); return x && !x.disabled; });
    bad = false;
    await page.click('#ask .tplfail button');
    await page.waitForSelector('#ask-tpl:not([hidden])');
    assert.equal(await page.$$eval('.tplfail', l => l.length), 0);
    assert.equal(await page.inputValue('#ask-name'), '我起的名');
    await page.click('#ask-tpl-btn');
    await page.waitForSelector('.tplopt[data-id="film"]');
  } finally { await page.close(); await b.close(); }
});
