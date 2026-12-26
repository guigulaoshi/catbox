// 「系统 › 上下文」：继承链顺序（全部项目 → 上级 → 本级）、docs/ 列表、文档只许读 docs/ 里面的。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext } from '../core/context.mjs';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('简介里的文件视图与设计文档：普通对话只有模板+对话、猫窝多一个根目录（含放行后的 runtime），屏蔽敏感文件，点文件弹预览框', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-about-files-'));
  const home = path.join(top, 'runtime'), chats = path.join(top, 'chats'), tpls = path.join(top, 'templates');
  const demoTpl = path.join(tpls, 'demo'), demoChat = path.join(chats, 'demo'), nest = path.join(chats, '猫窝');
  await mkdir(path.join(home, 'logs'), { recursive: true });
  await mkdir(path.join(home, 'secrets'), { recursive: true });
  await mkdir(path.join(demoTpl, 'sub'), { recursive: true });
  await mkdir(path.join(demoChat, '.catbox', 'docs'), { recursive: true });
  await mkdir(path.join(demoChat, '.local'), { recursive: true });
  await mkdir(path.join(demoChat, 'work'), { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });

  await writeFile(path.join(top, 'DESIGN.md'), '# 顶层设计\n');
  await writeFile(path.join(home, 'logs', 'main.log'), 'ok\n');
  await writeFile(path.join(home, 'secrets', 'key.json'), '{"k":1}');
  await writeFile(path.join(home, 'devices.json'), '{}');
  await writeFile(path.join(demoTpl, 'template.json'), JSON.stringify({ name: '演示', description: '演示模板', tabs: [] }));
  await writeFile(path.join(demoTpl, 'DESIGN.md'), '# 模板设计\n核心结构\n');
  await writeFile(path.join(demoTpl, 'sub', 'code.js'), 'export const x = 1;\n');
  await writeFile(path.join(demoChat, '.catbox', 'chat.json'), JSON.stringify({ id: 'demo', name: '演示对话', template: 'demo' }));
  await writeFile(path.join(demoChat, 'AGENTS.md'), '## 现状\n- 正常\n');
  await writeFile(path.join(demoChat, '.catbox', 'docs', '方案.md'), '# 方案\n');
  await writeFile(path.join(demoChat, 'README.md'), '# 对话说明\n');
  await writeFile(path.join(demoChat, 'work', 'draft.txt'), '草稿');
  await writeFile(path.join(demoChat, '.local', 'notes.md'), '# 本机私有笔记\n');
  await writeFile(path.join(demoChat, '.local', 'token.json'), '{"secret":1}');
  await writeFile(path.join(demoChat, '.env'), 'KEY=secret\n');
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'demo', dir: demoChat }]));

  const box = createCatbox({ home, selfDir: plat, bundleDir: top, chatsDir: chats, catboxDir: nest, templatesDir: tpls, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    // 猫窝有 根目录 + 模板 + 对话，且根目录看得到 runtime，进 runtime 只列放行目录
    const rootSc = await fetch(`${base}/api/files/scopes?id=catbox`).then(r => r.json());
    assert.deepEqual(rootSc.scopes.map(s => s.key), ['root', 'template', 'chat']);
    const topEntries = (await fetch(`${base}/api/files?id=catbox&scope=root`).then(r => r.json())).entries.map(e => e.name);
    assert.ok(topEntries.includes('runtime') && topEntries.includes('DESIGN.md'), '根目录看得见 runtime 和 DESIGN.md');
    const rtEntries = (await fetch(`${base}/api/files?id=catbox&scope=root&path=runtime`).then(r => r.json())).entries.map(e => e.name);
    assert.deepEqual(rtEntries, ['logs'], 'runtime 只展示放行目录，屏蔽 secrets 和 devices.json');
    assert.equal((await fetch(`${base}/api/files?id=catbox&scope=root&path=runtime/secrets`)).status, 404);

    // 普通对话只有 模板 + 对话
    const sc = await fetch(`${base}/api/files/scopes?id=demo`).then(r => r.json());
    assert.deepEqual(sc.scopes.map(s => s.key), ['template', 'chat']);
    assert.ok(sc.designDocs.some(d => d.name === 'DESIGN.md'), '扫出模板设计文档');
    assert.ok(sc.designDocs.some(d => d.name === 'README.md'), '扫出对话说明文档');

    const chatRoot = await fetch(`${base}/api/files?id=demo&scope=chat`).then(r => r.json());
    const chatNames = chatRoot.entries.map(e => e.name);
    assert.ok(chatNames.includes('work') && chatNames.includes('README.md') && chatNames.includes('.catbox') && chatNames.includes('.local'), '对话视图包含工作文件、.catbox 与 .local');
    assert.ok(!chatNames.includes('.env'), '屏蔽 .env');

    const localList = (await fetch(`${base}/api/files?id=demo&scope=chat&path=.local`).then(r => r.json())).entries.map(e => e.name);
    assert.deepEqual(localList, ['notes.md'], '.local 里只显示非敏感文件，屏蔽 token.json');

    const badEscape = await fetch(`${base}/api/files?id=demo&scope=chat&path=..`);
    assert.equal(badEscape.status, 404, '不许跳出 scope 目录');

    const secretRead = await fetch(`${base}/api/file/read?path=${encodeURIComponent(path.join(demoChat, '.local', 'token.json'))}`);
    assert.equal(secretRead.status, 404, '/api/file/read 拒绝 .local 里的令牌文件');

    const localNoteRead = await fetch(`${base}/api/file/read?path=${encodeURIComponent(path.join(demoChat, '.local', 'notes.md'))}`).then(r => r.json());
    assert.equal(localNoteRead.exists, true);
    assert.match(localNoteRead.text, /本机私有笔记/);

    const tplRead = await fetch(`${base}/api/file/read?path=${encodeURIComponent(path.join(demoTpl, 'DESIGN.md'))}`).then(r => r.json());
    assert.equal(tplRead.exists, true);
    assert.match(tplRead.text, /模板设计/);

    // 页面交互校验：简介里显示设计文档，切到「文件」看 模板 / 对话，进子目录，点文件弹预览
    await page.addInitScript(() => {
      window.__popups = [];
      window.open = u => { window.__popups.push({ open: u }); };
    });
    await page.goto(`${base}/raw/catbox/tabs/context/index.html?id=demo`);
    await page.waitForSelector('#design-docs .chip', { timeout: 5000 });
    const chips = await page.$$eval('#design-docs .chip', els => els.map(e => e.textContent));
    assert.ok(chips.some(t => t.includes('DESIGN.md')), '简介格式化视图展示设计文档');

    // 切到「文件」非格式化视图
    await page.click('#subtabs button[data-tab="files"]');
    await page.waitForSelector('#file-scopes button[data-scope="template"]', { timeout: 5000 });
    const scopeLabels = await page.$$eval('#file-scopes button', els => els.map(e => e.textContent));
    assert.deepEqual(scopeLabels, ['模板', '对话']);

    // 在「模板」里进 sub 目录，再点 code.js 触发预览
    await page.click('#file-list button.frow:has-text("sub")');
    await page.waitForSelector('#file-list button.frow:has-text("code.js")', { timeout: 5000 });
    await page.click('#file-list button.frow:has-text("code.js")');
    const opened1 = await page.evaluate(() => window.__popups.at(-1)?.open || '');
    assert.match(opened1, /tabs\/file\/index\.html\?path=.*code\.js/);

    // 切到「对话」能进 .local 看 notes.md，看不到 token.json
    await page.click('#file-scopes button[data-scope="chat"]');
    await page.waitForSelector('#file-list button.frow:has-text(".local")', { timeout: 5000 });
    await page.click('#file-list button.frow:has-text(".local")');
    await page.waitForSelector('#file-list button.frow:has-text("notes.md")', { timeout: 5000 });
    const privNames = await page.$$eval('#file-list .fname', els => els.map(e => e.textContent));
    assert.deepEqual(privNames, ['notes.md']);

    // 一个目录几千个文件：只列前 1000 个（文件夹在前），底下说还有几个
    await mkdir(path.join(demoChat, 'many', 'zdir'), { recursive: true });
    await Promise.all(Array.from({ length: 1200 }, (_, i) => writeFile(path.join(demoChat, 'many', `f${i}.txt`), '')));
    const many = await fetch(`${base}/api/files?id=demo&scope=chat&path=many`).then(r => r.json());
    assert.deepEqual([many.entries.length, many.more, many.entries[0].name, many.entries[1].name, many.entries.at(-1).name], [1000, 201, 'zdir', 'f0.txt', 'f998.txt']);
    await page.evaluate(() => document.querySelector('#file-crumbs button')?.click());
    await page.waitForSelector('#file-list button.frow:has-text("many")', { timeout: 5000 });
    await page.click('#file-list button.frow:has-text("many")');
    await page.waitForSelector('#file-list .empty:has-text("还有 201 个没列出")', { timeout: 5000 });
    assert.equal(await page.$$eval('#file-list button.frow', els => els.length), 1000);

    // 手机上看 Markdown：没空格的长单词不撑出整页横向滚动；宽表横着滚，表头不一个字一行
    const wide = path.join(demoChat, 'wide.md');
    await writeFile(wide, `# 行程\n\n${'Supercalifragilistic'.repeat(10)}\n\n| 日期 | 地点 | 交通 | 住宿 | 预算 | 备注 | 联系人 |\n|---|---|---|---|---|---|---|\n| 4月1日 | 京都市左京区某某町一丁目 | 新干线 | 某某酒店豪华双床房 | 35000 日元 | 需要提前预约 | 张三 |\n`);
    const phone = await browser.newPage({ viewport: { width: 390, height: 800 } });
    try {
      await phone.goto(`${base}/raw/catbox/tabs/file/index.html?path=${encodeURIComponent(wide)}`);
      await phone.waitForSelector('.md table');
      assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 390, '整页不横向溢出');
      const th = await phone.$$eval('.md th', l => l.map(e => Math.round(e.getBoundingClientRect().height)));
      assert.ok(Math.max(...th) < 40, `表头一行：${th}`);
      assert.ok(await phone.$eval('.md .tblin', t => t.scrollWidth > t.clientWidth), '宽表在自己里面横着滚');
      // 文档里的目录锚点：点了滚到那一节
      const toc = path.join(demoChat, 'toc.md');
      await writeFile(toc, `# 说明\n\n[去用法](#用法-第二步)\n\n${'段落\n\n'.repeat(60)}## 用法 第二步\n\n${'后文\n\n'.repeat(60)}`);
      await phone.goto(`${base}/raw/catbox/tabs/file/index.html?path=${encodeURIComponent(toc)}`);
      await phone.click('.md a:has-text("去用法")');
      const near = await phone.waitForFunction(() => { const t = document.getElementById('md-用法-第二步')?.getBoundingClientRect().top; return t != null && t >= -2 && t < 200; }, null, { timeout: 3000 }).then(() => true, () => false);
      assert.equal(near, true, '点目录滚到了那一节');
      // 各级入口的路径放不下：省掉前面，露着最后几层（分得出是哪一级）
      await phone.setViewportSize({ width: 320, height: 700 });
      await phone.goto(`${base}/raw/catbox/tabs/context/index.html?id=demo`);
      await phone.waitForSelector('.lv-path');
      const tails = await phone.$$eval('.lv-path', l => l.filter(e => e.offsetParent).map(e => {
        const t = e.querySelector('bdi')?.firstChild || e.firstChild, r = document.createRange(), box = e.getBoundingClientRect();
        r.setStart(t, t.length - 1); r.setEnd(t, t.length); const last = r.getBoundingClientRect();
        return { cut: e.scrollWidth > e.clientWidth + 1 || last.right > box.right + 1, lastIn: last.right <= box.right + 1 && last.left >= box.left - 1, title: e.title };
      }));
      assert.ok(tails.some(x => x.cut), `测试的路径要够长：${JSON.stringify(tails)}`);
      for (const x of tails) assert.ok(x.lastIn && x.title, `最后一层露着、悬停看全路径：${JSON.stringify(x)}`);
      // 对话名很长又没空格：省略号收住，整页不横着滚，悬停看全名
      const long = '很长'.repeat(150);
      const made = await fetch(`${base}/api/tree/add`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ name: long }) }).then(r => r.json());
      assert.ok(made.id, JSON.stringify(made));
      await phone.goto(`${base}/raw/catbox/tabs/context/index.html?id=${encodeURIComponent(made.id)}`);
      await phone.waitForSelector('.about-name');
      await phone.waitForSelector('.lv-name');
      assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 320, '长对话名不撑出整页横向滚动');
      assert.ok(await phone.$$eval('.lv-name, .about-name', l => l.filter(e => e.textContent.startsWith('很长很长')).every(e => e.title === e.textContent)), '悬停看全名');
    } finally { await phone.close(); }
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
