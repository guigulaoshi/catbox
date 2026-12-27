// 「简介 › 规范」：按继承顺序列出这段对话的 Agent 读到的规范（各级 AGENTS.md——对话目录根上的或 .catbox/ 里的、模板 SKILL.md、规范里点名的技能），能搜
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext } from '../core/context.mjs';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

async function fixture() {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-rules-'));
  const root = path.join(top, 'root'), chats = path.join(root, 'chats'), life = path.join(chats, 'life'), trip = path.join(life, 'trip'), tpl = path.join(root, 'templates', 'trip'), skills = path.join(root, 'skills');
  for (const d of [path.join(life, '.catbox'), path.join(trip, '.catbox'), tpl, path.join(skills, 'demo-skill')]) await mkdir(d, { recursive: true });
  await writeFile(path.join(root, 'AGENTS.md'), '# 总规矩\n\n- 一律中文\n');
  await writeFile(path.join(chats, 'AGENTS.md'), '# 对话共享\n\n做法见 skills/demo-skill。\n');
  await symlink('AGENTS.md', path.join(chats, 'CLAUDE.md'));
  await writeFile(path.join(life, 'AGENTS.md'), '# 生活\n\n## 规范\n\n- 周末不排事\n\n## 现状\n\n- 正常\n');
  // 旅行自己是个代码仓库：根上的 AGENTS.md 是代码的，个人的那份在 .catbox/AGENTS.md
  await mkdir(path.join(trip, '.git'));
  await writeFile(path.join(trip, '.catbox', 'AGENTS.md'), '# 旅行\n\n## 规范\n\n- 住宿选近地铁的\n');
  await writeFile(path.join(trip, 'AGENTS.md'), '# 旅行自己的规矩\n');
  await writeFile(path.join(tpl, 'SKILL.md'), '# 旅行模板说明\n');
  await writeFile(path.join(skills, 'demo-skill', 'SKILL.md'), '# 示例技能\n\n先量后改。\n');
  return { top, root, chats, life, trip, tpl, skills };
}

test('规范接口：总目录 → 全部对话 → 上级 → 本级，软链同一份只算一次，.catbox/ 里的个人那份也算，带上点名的技能', async () => {
  const f = await fixture();
  try {
    const nodes = [{ id: 'life', name: '生活', dir: f.life }, { id: 'life.trip', name: '旅行', dir: f.trip, templateDir: f.tpl }];
    const tree = { trail: async id => (id === 'life.trip' ? nodes : nodes.slice(0, 1)) };
    const ctx = createContext({ tree, chatsDir: f.chats, rootDir: f.root, skillsDir: f.skills });
    const got = await ctx.rules('life.trip');
    ctx.close();
    assert.deepEqual(got.map(r => [r.level, r.kind]), [['总目录', 'agents'], ['全部对话', 'agents'], ['生活', 'agents'], ['旅行', 'agents'], ['旅行', 'template'], ['旅行', 'agents'], ['技能', 'skill']]);
    assert.match(got.find(r => r.level === '生活').text, /周末不排事/);
    assert.match(got.filter(r => r.level === '旅行').at(-1).text, /住宿选近地铁/, '代码仓库里的对话读 .catbox/AGENTS.md');
    assert.equal(got.find(r => r.kind === 'skill').name, 'demo-skill');
    // 猫窝：平台的 AGENTS.md 算它的模板说明
    const plat2 = path.join(f.top, 'plat'), nest = path.join(f.chats, 'nest');
    await mkdir(plat2, { recursive: true }); await mkdir(nest, { recursive: true });
    await writeFile(path.join(plat2, 'AGENTS.md'), '# 平台约定\n');
    const c2 = createContext({ tree: { trail: async () => [{ id: 'catbox', name: '猫窝', dir: nest }] }, chatsDir: f.chats, rootDir: f.root, skillsDir: f.skills, platformDir: plat2 });
    const cat = await c2.rules('catbox'); c2.close();
    assert.ok(cat.some(r => r.level === '猫窝' && /平台约定/.test(r.text)), '猫窝带上平台的 AGENTS.md');
  } finally { await rm(f.top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('简介里的「规范」页：等的时候转圈，按级列出，能搜', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const f = await fixture(), home = path.join(f.top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(f.life, '.catbox', 'chat.json'), JSON.stringify({ id: 'life', name: '生活' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: f.life }]));
  const box = createCatbox({ home, selfDir: plat, chatsDir: f.chats, catboxDir: path.join(f.top, 'nest'), skillsDir: f.skills, templatesDir: path.join(f.root, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  let release; const held = new Promise(r => { release = r; });
  await page.route('**/api/context/rules*', async r => { await held; await r.continue(); });
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/context/index.html?id=life&view=rules`);
    await page.waitForSelector('#pane-rules:not([hidden]) #rules-list .cb-loading');
    release();
    await page.waitForSelector('#rules-list details');
    const secs = await page.$$eval('#rules-list h2.sec', l => l.map(e => e.textContent));
    assert.ok(secs.includes('全部对话') && secs.includes('生活') && secs.includes('技能'), `按级分组：${secs}`);
    assert.ok(await page.$eval('#rules-list', e => e.textContent.includes('周末不排事')), '本级 AGENTS.md');
    // 搜：只留对得上的，自动展开
    await page.fill('#rules-q', '周末');
    await page.waitForFunction(() => document.querySelectorAll('#rules-list details').length === 1);
    assert.equal(await page.$eval('#rules-list details', e => e.open), true);
    assert.match(await page.textContent('#rules-list details .md'), /周末不排事/);
    await page.fill('#rules-q', '对不上的词');
    await page.waitForSelector('#rules-list .empty');
    // 外壳「系统」的子菜单里这一页叫「文档」（里面分简介、规范、文件）
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForSelector('.node[data-id="life"]');
    await page.click('.node[data-id="life"] .name');
    await page.click('[role="tab"]:has(.tlabel:text-is("系统"))');
    await page.waitForFunction(() => [...document.querySelectorAll('.setnav')].some(n => n.offsetParent && n.querySelector('button')));
    const items = await page.$$eval('.setnav', l => [...l.find(n => n.offsetParent).querySelectorAll('button')].map(e => e.textContent));
    assert.ok(items.includes('文档') && !items.includes('简介'), `系统子菜单：${items}`);
  } finally { await page.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(f.top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('文档页头一次就读不到：说没连上、给重试，不一直转圈；点重试读到了照常画', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-context-fail-'));
  const home = path.join(top, 'home'), chats = path.join(top, 'chats');
  await mkdir(home, { recursive: true });
  await mkdir(chats, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }).then(r => r.json());
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  let bad = true;
  await page.route(/\/api\/(context\?|skills\/about)/, r => (bad ? r.fulfill({ status: 503, json: {} }) : r.continue()));
  try {
    await page.goto(`${base}/raw/catbox/tabs/context/index.html?id=catbox&lang=zh`);
    await page.waitForSelector('#head button:text-is("重试")');
    assert.match(await page.textContent('#head'), /没连上/);
    await page.click('#subtabs [data-tab="files"]');
    await page.waitForFunction(() => /没连上/.test(document.getElementById('file-list').textContent));
    bad = false;
    await page.click('#subtabs [data-tab="about"]');
    await page.click('#head button:text-is("重试")');
    await page.waitForFunction(() => document.querySelectorAll('#tabs .row').length > 0);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('简介页：/api/compat 与 /api/files/scopes 挂起时不阻塞头部、页面与文档列表首屏渲染，返回后独立填入', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const f = await fixture(), home = path.join(f.top, 'home'), nest = path.join(f.chats, '猫窝');
  await mkdir(home, { recursive: true });
  await mkdir(nest, { recursive: true });
  await writeFile(path.join(nest, 'AGENTS.md'), '# 猫窝\n\n## 规范\n\n- 稳步推进\n');
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: f.chats, catboxDir: nest, skillsDir: f.skills, templatesDir: path.join(f.root, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  let releaseCompat, releaseScopes;
  const heldCompat = new Promise(r => { releaseCompat = r; });
  const heldScopes = new Promise(r => { releaseScopes = r; });
  await page.route('**/api/compat', async r => {
    await heldCompat;
    await r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        hosts: [{ id: 'catbox', name: 'CatBox' }],
        templates: [{ id: 'demo', name: '示例模板', hosts: [{ id: 'catbox', status: 'ok', tested: '2026-12-26', issues: '' }] }],
        caps: { chat: '对话' },
        agents: [{ name: 'Claude', status: 'ok', tested: '2026-12-26', caps: { chat: true }, notes: '' }],
      }),
    });
  });
  await page.route('**/api/files/scopes*', async r => { await heldScopes; await r.continue(); });
  try {
    await page.goto(`${base}/raw/catbox/tabs/context/index.html?id=catbox&lang=zh`);
    // /api/compat 和 /api/files/scopes 仍挂起：简介头部/README、页面列表、本级文档列表已立刻渲染，兼容区显示转圈
    await page.waitForFunction(() => document.querySelectorAll('#tabs .row').length > 0 && document.querySelectorAll('#levels details').length > 0, null, { timeout: 5000 });
    await page.waitForSelector('#compat:not([hidden]) .cb-loading', { timeout: 5000 });
    assert.equal(await page.$eval('#compat-head', e => e.hidden), false, '兼容标题可见');
    assert.equal(await page.$eval('#head', e => !e.querySelector('.cb-loading')), true, '首屏头部不在转圈等待 /api/compat');
    // 放行 /api/compat 与 /api/files/scopes：兼容总表独立填入，转圈消失
    releaseCompat();
    releaseScopes();
    await page.waitForFunction(() => document.querySelectorAll('#compat table.cbt').length === 2 && !document.querySelector('#compat .cb-loading'), null, { timeout: 5000 });
    assert.match(await page.textContent('#compat'), /示例模板/);
  } finally {
    releaseCompat?.();
    releaseScopes?.();
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(f.top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
