// 「设置 › 通用」的「模板和技能」：贴链接装、更新、移除，点了马上转圈，没成说原因；英文和手机宽度不挤
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
for (const k of Object.keys(process.env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX)$/.test(k)) delete process.env[k];
const g = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { stdio: 'ignore' });

test('设置里贴 GitHub 链接装模板：装好列出来、新建对话选得到；有新版出更新按钮；移除点两下；没成弹原因', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ui-addons-')), src = path.join(top, 'hub', 'ann', 'paper-crane.git'), env = process.env.GIT_CONFIG_GLOBAL;
  await mkdir(src, { recursive: true }); await mkdir(path.join(top, 'home')); await mkdir(path.join(top, 'templates')); await mkdir(path.join(top, 'skills'));
  const commit = async text => { await writeFile(path.join(src, 'template.json'), JSON.stringify({ name: '折纸', description: text, en: { name: 'Origami', description: text } })); g(src, 'add', '-A'); g(src, 'commit', '-qm', 'x'); };
  g(src, 'init', '-q', '-b', 'main'); await commit('one');
  await writeFile(path.join(top, 'gitconfig'), `[url "${path.join(top, 'hub').replaceAll('\\', '/')}/"]\n\tinsteadOf = https://github.com/\n`); process.env.GIT_CONFIG_GLOBAL = path.join(top, 'gitconfig');
  const box = createCatbox({ home: path.join(top, 'home'), selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), skillsDir: path.join(top, 'skills'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  t.after(async () => { if (env === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = env; box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const base = `http://127.0.0.1:${box.server.address().port}`, page = await browser.newPage({ viewport: { width: 760, height: 800 } }), said = [];
  page.on('dialog', d => { said.push(d.message()); void d.accept(); });
  const shot = async name => { if (process.env.SHOT) await page.locator('#sec-addons').screenshot({ path: path.join(process.env.SHOT, `${name}.png`) }); };
  try {
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?id=catbox&lang=zh#general`);
    await page.waitForFunction(() => !document.querySelector('#addon-list .cb-loading'));
    assert.match(await page.textContent('#sec-addons'), /非官方，风险自负/); assert.equal(await page.locator('.addon-row').count(), 0);
    await page.fill('#addon-url', 'https://example.com/x'); await page.click('#addon-add');
    await page.waitForFunction(() => !document.querySelector('#addon-add').hasAttribute('aria-busy')); assert.deepEqual(said.splice(0), ['要 GitHub 仓库首页的链接']); assert.equal(await page.inputValue('#addon-url'), 'https://example.com/x', '写的还在');
    // 请求慢着的时候按钮已经在转
    let letGo; const held = new Promise(r => { letGo = r; });
    await page.route('**/api/addons/install', async r => { await held; await r.continue(); });
    await page.fill('#addon-url', 'https://github.com/ann/paper-crane'); await page.click('#addon-add');
    assert.equal(await page.getAttribute('#addon-add', 'aria-busy'), 'true', '点了马上转圈'); letGo();
    await page.waitForSelector('.addon-row'); assert.match(await page.textContent('.addon-row'), /折纸.*模板.*ann\/paper-crane/); await page.waitForFunction(() => document.querySelector('#addon-url').value === '');
    assert.equal(await page.locator('.addon-row .ag-update').count(), 0); await shot('installed');
    assert.ok((await fetch(`${base}/api/templates`).then(r => r.json())).templates.some(x => x.id === 'paper-crane'));

    await commit('two'); await writeFile(path.join(top, 'home', 'addons.json'), JSON.stringify({ 'template:paper-crane': { sha: execFileSync('git', ['-C', src, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), at: 1 } }));
    await page.setViewportSize({ width: 360, height: 760 }); await page.goto(`${base}/raw/catbox/tabs/settings/index.html?id=catbox&lang=en#general`); await page.reload();
    await page.waitForSelector('.addon-row .ag-update'); await shot('update-phone-en');
    assert.deepEqual(await page.evaluate(() => { const s = document.querySelector('#sec-addons'); return [/[一-鿿]/.test(s.innerText + s.querySelector('input').placeholder), s.scrollWidth > s.clientWidth, document.documentElement.scrollWidth > innerWidth]; }), [false, false, false], '没有漏翻的中文，不挤出去');
    await page.click('.addon-row .ag-update'); await page.waitForFunction(() => document.querySelector('.addon-row') && !document.querySelector('.addon-row .ag-update'));
    assert.ok((await fetch(`${base}/api/templates`).then(r => r.json())).templates.some(x => x.description === 'two'));

    await page.click('.addon-acts .pickbtn'); await page.waitForSelector('.addon-acts .pickbtn.sure'); assert.equal(await page.locator('.addon-row').count(), 1, '第一下不动'); await shot('sure');
    await page.click('.addon-acts .pickbtn.sure'); await page.waitForFunction(() => !document.querySelector('.addon-row')); assert.deepEqual(said, []);
  } finally { await page.close(); }
});

test('装到一半服务重启、结果没了：说一声，按钮放开还能再点', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ui-addons-'));
  const box = createCatbox({ home: path.join(top, 'home'), selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), skillsDir: path.join(top, 'skills'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage(), said = [], asked = [];
  t.after(async () => { await page.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  page.on('dialog', d => { said.push(d.message()); void d.accept(); });
  let job = null; const target = 'ann/paper-crane';
  await page.route('**/api/addons', r => r.fulfill({ json: { items: [], job, last: null } }));
  await page.route('**/api/addons/install', r => { asked.push(1); job = { what: 'install', target }; return r.fulfill({ json: { ok: true, target } }); });
  await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?id=catbox&lang=zh#general`);
  await page.waitForFunction(() => !document.querySelector('#addon-list .cb-loading'));
  const add = async () => { await page.fill('#addon-url', `https://github.com/${target}`); await page.click('#addon-add'); await page.waitForFunction(() => document.querySelector('#addon-add').textContent === '正在安装…'); };
  await add(); assert.deepEqual(said, []);
  job = null; box.events.emit('addons');
  await page.waitForFunction(() => document.querySelector('#addon-add').textContent === '安装');
  assert.deepEqual(said, ['没拿到结果，看看下面的列表里有没有']); assert.match(await page.inputValue('#addon-url'), /paper-crane/, '链接还在');
  await add(); assert.equal(asked.length, 2, '再点照样发得出去');
});
