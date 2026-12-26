// 依赖与工具清单的界面：模板要的工具没装时右栏先换成「需要工具」页，点安装装好了自己换回真页面；「开发 › 依赖」合并外部工具与技能，按对话作用域展示，闲置工具能删
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const SKIP = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

async function setup() {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tools-ui-'));
  const home = path.join(top, 'home'), proj = path.join(top, 'cut1'), tpl = path.join(top, 'templates', 'cut'), toolsDir = path.join(top, 'tools');
  for (const d of [home, path.join(proj, '.catbox'), tpl, toolsDir]) await mkdir(d, { recursive: true });
  const site = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><meta charset="utf-8"><p id="real">真页面</p>'); });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  await writeFile(path.join(tpl, 'template.json'), JSON.stringify({ name: '剪辑', description: '剪视频', en: { name: 'Edit', description: 'Cut videos', tabs: { cut: { name: 'Edit' } } }, requiresTools: ['demo', { id: 'manual', optional: true }], tabs: [{ id: 'cut', name: '剪辑', url: `http://127.0.0.1:${site.address().port}/` }] }));
  await writeFile(path.join(tpl, 'SKILL.md'), '---\nname: cut\ndescription: Cut template skill\n---\n# Cut\n');
  await writeFile(path.join(proj, '.catbox', 'chat.json'), JSON.stringify({ id: 'cut1', name: '剪一条', template: 'cut' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'cut1', dir: proj }]));
  const registry = [
    { id: 'demo', name: 'Demo', use: '剪视频要的', en: { use: 'Needed to cut' }, size: 12, managed: true, check: [{ paths: { all: ['{tools}/demo/ok'] } }], install: { all: { run: 'sleep 1 && mkdir -p "{tools}/demo/ok"' } } },
    { id: 'manual', name: 'Manual', use: '要密码装的', en: { use: 'Needs a password' }, size: 5, check: [{ bins: ['cbx-no-such-tool'] }], install: { all: { user: 'sudo apt install manual' } } },
    { id: 'spare', name: 'Spare', use: '没人用的', en: { use: 'Unused' }, size: 7, managed: true, check: [{ paths: { all: ['{tools}/spare/ok'] } }], install: { all: { run: 'true' } } },
  ];
  await mkdir(path.join(toolsDir, 'spare', 'ok'), { recursive: true });
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), toolsDir, toolsOptions: { registry }, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  return {
    base: `http://127.0.0.1:${box.server.address().port}/`, toolsDir,
    async close() { box.server.closeAllConnections?.(); box.server.close(); site.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); },
  };
}
let dbg = async () => '';
const until = async (fn, what, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() > end) throw new Error(`等不到${what}：${await dbg()}`); await new Promise(r => setTimeout(r, 100)); } };

test('模板要的工具没装：右栏先是「需要工具」页（必须的才列），点安装装好了自己换回真页面', { skip: SKIP }, async () => {
  const s = await setup();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(`${s.base}?lang=zh`);
    await page.click('.node[data-id="cut1"] button.name');
    const need = await until(async () => page.frames().find(f => f.url().includes('/tabs/need/')), '「需要工具」页');
    await need.waitForSelector('li .name');   // 列表一开始是一格转圈（也是 li），等真条目画出来再读
    const rows = await need.$$eval('li .name', a => a.map(x => x.textContent));
    assert.deepEqual(rows, ['Demo'], '只列必须的、没装的');
    assert.equal(await need.textContent('li .size'), '约 12 MB');
    dbg = async () => JSON.stringify({ frames: page.frames().map(f => f.url()), need: await need.textContent('body').catch(e => String(e)) });
    await need.click('li button');
    // 真页面在另一个端口（外壳给地址加了 ?lang=）
    const isReal = f => { try { const u = new URL(f.url()); return u.protocol === 'http:' && u.origin !== new URL(s.base).origin && u.pathname === '/'; } catch { return false; } };
    await until(async () => page.frames().some(isReal) && existsSync(path.join(s.toolsDir, 'demo', 'ok')), '装好换回真页面');
    const real = page.frames().find(isReal);
    assert.equal(await real.textContent('#real'), '真页面');
  } finally { await page.close(); await s.close(); }
});

test('开发 › 依赖：装没装、多大、谁在用、要密码的给命令；闲置的点两下删掉；按对话过滤工具与技能；设置无工具、简介无技能；英文界面没有中文', { skip: SKIP }, async () => {
  const s = await setup();
  const page = await browser.newPage({ viewport: { width: 760, height: 900 } });
  try {
    await page.goto(`${s.base}raw/catbox/tabs/dev/index.html?lang=zh#deps`);
    await page.waitForSelector('#tools .dep-row');
    const row = name => page.locator('#tools .dep-row', { has: page.locator(`b:text-is("${name}")`) });
    assert.match(await row('Demo').textContent(), /没装.*约 12 MB.*剪视频要的.*剪辑/);
    assert.equal(await row('Demo').locator('button').textContent(), '安装');
    assert.match(await row('Manual').textContent(), /sudo apt install manual/, '要密码的给命令');
    assert.equal(await row('Manual').locator('button').count(), 0, '要密码的不给安装钮');
    assert.match(await row('Spare').textContent(), /闲置/);
    const del = row('Spare').locator('button');
    await del.click();
    assert.equal(await del.textContent(), '确认删除');
    await del.click();
    await until(async () => !existsSync(path.join(s.toolsDir, 'spare')), '删掉');
    await until(async () => /没装/.test(await row('Spare').textContent()), '删完列表跟着变');

    // 普通对话的「开发 › 依赖」只显示本模板声明的工具依赖（带可选标记）与本对话的技能
    await page.goto(`${s.base}raw/catbox/tabs/dev/index.html?id=cut1&lang=zh#deps`);
    await page.waitForSelector('#tools .dep-row');
    const scopedNames = await page.$$eval('#tools .dep-row b', a => a.map(x => x.textContent));
    assert.deepEqual(scopedNames, ['Demo', 'Manual'], '只显示当前模板声明的工具依赖');
    assert.match(await row('Manual').textContent(), /可选/);
    await page.waitForSelector('#skills .dep-card');
    assert.match(await page.textContent('#skills'), /剪辑.*模板/);

    // 确认「设置」不再有工具页签、「简介」不再有技能块
    await page.goto(`${s.base}raw/catbox/tabs/settings/index.html?lang=zh`);
    await page.waitForSelector('#subtabs button');
    assert.equal(await page.locator('#subtabs button[data-tab="tools"]').count(), 0, '设置不再有工具页签');
    await page.goto(`${s.base}raw/catbox/tabs/context/index.html?id=cut1&lang=zh`);
    await page.waitForSelector('#head .about-name');
    assert.equal(await page.locator('#skills').count(), 0, '简介不再有技能块');

    // 英文界面：猫窝全量与普通对话作用域都没有残留中文
    await page.goto(`${s.base}raw/catbox/tabs/dev/index.html?lang=en#deps`);
    await page.waitForSelector('#tools .dep-row');
    const text = await page.textContent('#tools');
    assert.match(text, /About 12 MB/); assert.match(text, /Needed to cut/); assert.match(text, /Install/);
    const left = (text.replace(/剪辑/g, '').match(/[一-鿿]+/g) || []);
    assert.deepEqual(left, [], `英文界面工具列表还有中文：${left.join('、')}`);
    assert.equal(await page.textContent('#subtabs button[data-tab="deps"]'), 'Dependencies');

    await page.goto(`${s.base}raw/catbox/tabs/dev/index.html?id=cut1&lang=en#deps`);
    await page.waitForSelector('#tools .dep-row');
    const scopedEn = await page.textContent('#body');
    assert.match(scopedEn, /Optional/);
    assert.match(scopedEn, /Tools/);
    assert.match(scopedEn, /Skills/);
    const leftScoped = (scopedEn.replace(/剪辑/g, '').match(/[一-鿿]+/g) || []);
    assert.deepEqual(leftScoped, [], `英文作用域依赖页还有中文：${leftScoped.join('、')}`);

    // 「需要工具」页英文：标题、大小、按钮都换了，工具名不翻
    await page.goto(`${s.base}raw/catbox/tabs/need/index.html?id=cut1&url=${encodeURIComponent('/raw/catbox/tabs/wait/index.html')}&lang=en`);
    await page.waitForSelector('li button');
    const need = await page.textContent('body');
    assert.match(need, /A few tools are missing/); assert.match(need, /About 12 MB/); assert.match(need, /Needed to cut/);
    assert.deepEqual(need.match(/[\u4e00-\u9fff]+/g) || [], [], '「需要工具」页英文没有中文');
    assert.equal(await page.$eval('li button', b => getComputedStyle(b).whiteSpace), 'nowrap');
    // 点安装时连不上：按钮回到「重试」能再点，不一直卡在「正在装」
    await page.route('**/api/tools/install', r => r.abort('failed'));
    await page.click('li button');
    await page.waitForFunction(() => { const b = document.querySelector('li button'); return b && !b.disabled; }, null, { timeout: 5000 });
    assert.equal(await page.textContent('li button'), 'Retry');
    assert.equal(await page.textContent('li .err:not([hidden])'), 'Couldn’t connect; try again later', '下面写为什么');
    // 服务器说装不了（要用户自己装）：照实写出来（不是只变成「重试」让人一直点）
    await page.unroute('**/api/tools/install');
    await page.route('**/api/tools/install', r => r.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: '这台电脑上要用户自己装' }) }));
    await page.click('li button');
    await page.waitForFunction(() => document.querySelector('li .err:not([hidden])')?.textContent.includes('yourself'), null, { timeout: 5000 });
    assert.equal(await page.textContent('li .err:not([hidden])'), 'On this computer you need to install it yourself');
  } finally { await page.close(); await s.close(); }
});

test('开发 › 依赖：点装、删时服务器说装不了或连不上，说一声为什么，按钮回到能点', { skip: SKIP }, async () => {
  const s = await setup();
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const said = [];
  page.on('dialog', d => { said.push(d.message()); void d.dismiss().catch(() => {}); });
  const waitSaid = async () => { for (let i = 0; i < 60 && !said.length; i++) await page.waitForTimeout(50); return said.splice(0); };
  try {
    await page.route('**/api/tools/install', r => r.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: '这台电脑上要用户自己装' }) }));
    await page.route('**/api/tools/remove', r => r.abort('failed'));
    await page.goto(`${s.base}raw/catbox/tabs/dev/index.html?lang=en#deps`);
    await page.waitForSelector('#tools .dep-row');
    const row = name => page.locator('#tools .dep-row', { has: page.locator('b', { hasText: name }) });
    await row('Demo').locator('button').click();
    assert.deepEqual(await waitSaid(), ['On this computer you need to install it yourself']);
    assert.equal(await row('Demo').locator('button').textContent(), 'Retry');
    assert.equal(await row('Demo').locator('button').isDisabled(), false);
    const del = row('Spare').locator('button');
    await del.click(); await del.click();
    assert.deepEqual(await waitSaid(), ['Couldn’t connect; try again later']);
    assert.ok(existsSync(path.join(s.toolsDir, 'spare')), '没删');
  } finally { await page.close(); await s.close(); }
});

