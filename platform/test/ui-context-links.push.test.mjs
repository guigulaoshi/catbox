// 「系统 › 文档」里点链接：相对路径在整个 App 上弹出来看，网址、邮件、电话开新窗口交给系统，框自己不跳走；
// 改 README 时输入法按 Esc 只取消候选，改过没存的按 Esc、换语言先问
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const browser = await openBrowser(), ui = { skip: browser ? false : '这台机器没装 Playwright' };
test.after(() => browser?.close());
const TEXT = '[规矩](DESIGN.md) [上级](../a%20b/x.md#L3) [外站](https://out.example/x) [信](mailto:a@b.example) [电话](tel:+10000000000)';
const DOCS = { '/api/tree': { nodes: [], home: '/home/me' }, '/api/files/scopes': { scopes: [], designDocs: [] },
  '/api/context/rules': { rules: [{ level: '总目录', kind: 'agents', name: 'AGENTS.md', path: '~/box/AGENTS.md', text: TEXT }] },
  '/api/context': { levels: [{ index: 0, own: true, name: '甲', path: '~/box/chats/a/.catbox/AGENTS.md', exists: true, text: `${TEXT} [说明](.catbox/docs/sub/说明.md)`, docs: [{ rel: 'sub/说明.md' }, { rel: 'sub/二.md' }] }] },
  '/api/context/doc': { rel: 'sub/说明.md', text: '[二](二.md) [别的](../../../other.md)' },
  '/api/skills/about': { template: { name: 'x' }, tabs: [], subs: [], manage: false, readme: { file: 'README.md', lang: 'zh', text: '# 原文', hasZh: true, hasEn: true } } };
async function open(view) {
  const srv = await chatPageServer((req, res, p) => { if (DOCS[p]) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(DOCS[p])); } });
  const page = await browser.newPage(), asked = []; let yes = false;
  page.on('dialog', d => { asked.push(d.message()); void (yes ? d.accept() : d.dismiss()).catch(() => {}); });
  // 像外壳那样装在框里，记下它要弹的窗和要开的网址
  await page.route('**/outer', r => r.fulfill({ contentType: 'text/html', body: `<script>popups = []; addEventListener('message', e => { if (e.data?.catbox === 'popup') popups.push(new URL(e.data.url, location).searchParams.get('path')); })</script><iframe style="width:900px;height:700px" src="/raw/catbox/tabs/context/index.html?id=x&view=${view}&lang=zh"></iframe>` }));
  await page.addInitScript(() => { window.opened = []; window.open = u => { window.opened.push(u); return null; }; });
  await page.goto(`${srv.base}/outer`);
  const f = page.frames().find(x => x.parentFrame());
  return { page, f, asked, agree: v => { yes = v; }, popups: () => page.evaluate(() => popups), close: async () => { await page.close(); srv.close(); } };
}

for (const [view, box, base] of [['rules', '#rules-list', '/home/me/box'], ['about', '#levels', '/home/me/box/chats/a']]) test(`文档里的链接（${view === 'rules' ? '规范' : '简介'}）：相对的弹出来看，网址、邮件、电话交给系统`, ui, async () => {
  const { page, f, popups, close } = await open(view);
  try {
    await f.click(`${box} details summary`);
    const at = f.url();
    await f.click(`${box} a:has-text("规矩")`);
    await page.waitForFunction(() => popups.length === 1);
    await f.click(`${box} a:has-text("上级")`);
    await page.waitForFunction(() => popups.length === 2);
    assert.deepEqual(await popups(), [`${base}/DESIGN.md`, `${base.replace(/\/[^/]+$/, '')}/a b/x.md#L3`]);
    for (const t of ['外站', '信', '电话']) await f.click(`${box} a:has-text("${t}")`);
    assert.deepEqual(await f.evaluate(() => window.opened), ['https://out.example/x', 'mailto:a@b.example', 'tel:+10000000000']);
    assert.equal(f.url(), at, '框没跳走');
    if (view === 'rules') return;
    // 本级文档在页内打开；文档里再点：同级的页内换过去，别处的弹出来
    await f.click(`${box} a:has-text("说明")`);
    await f.click('#doc-body a:has-text("别的")');
    await page.waitForFunction(() => popups.length === 3);
    assert.equal((await popups())[2], `${base}/other.md`);
  } finally { await close(); }
});

test('改 README：拼字时的 Esc 不关编辑框；改过没存，按 Esc、点 English 先问，不同意就留着', ui, async () => {
  const { f, asked, agree, close } = await open('about');
  try {
    await f.click('#readme-edit-btn');
    const open = () => f.evaluate(() => !document.getElementById('readme-edit').hidden), text = () => f.inputValue('#readme-ta');
    await f.fill('#readme-ta', '改了一大段');
    await f.evaluate(() => { const ta = document.getElementById('readme-ta'); for (const o of [{ isComposing: true }, { keyCode: 229 }]) ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...o })); });
    assert.ok(await open()); assert.equal(asked.length, 0);
    await f.press('#readme-ta', 'Escape');
    assert.equal(asked.length, 1); assert.ok(await open());
    await f.click('#readme-en');
    assert.equal(asked.length, 2); assert.ok(await open()); assert.equal(await text(), '改了一大段');
    agree(true);
    await f.press('#readme-ta', 'Escape');
    assert.equal(await open(), false);
    // 没改过的不问
    await f.click('#readme-edit-btn'); await f.press('#readme-ta', 'Escape');
    assert.equal(asked.length, 3); assert.equal(await open(), false);
  } finally { await close(); }
});

test('文档阅读：.catbox/docs 相对图片经 /api/file/read 加载、#宽表 锚点可跳转，AGENTS.md 与规范页相对图片同样正常', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-doc-img-'));
  const home = path.join(top, 'home'), chats = path.join(top, 'chats'), demo = path.join(chats, 'demo');
  const docsSub = path.join(demo, '.catbox', 'docs', 'sub');
  await mkdir(home, { recursive: true });
  await mkdir(docsSub, { recursive: true });
  await writeFile(path.join(demo, '.catbox', 'chat.json'), JSON.stringify({ id: 'demo', name: '演示' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'demo', dir: demo }]));
  await writeFile(path.join(demo, 'cover.png'), PNG_1X1);
  await writeFile(path.join(docsSub, 'chart.png'), PNG_1X1);
  await writeFile(path.join(demo, 'AGENTS.md'), '# 演示\n\n![封面](cover.png)\n\n[打开第二章](.catbox/docs/sub/第二%20章.md#目标标题)\n');
  await writeFile(
    path.join(docsSub, '说明.md'),
    '# 说明\n\n[跳到宽表](#宽表) [跳到第二章](第二%20章.md#目标标题)\n\n![图表](chart.png)\n\n'
    + '占位段落\n\n'.repeat(60)
    + '## 宽表\n\n| 列一 | 列二 |\n| --- | --- |\n| 甲 | 乙 |\n\n'
    + '结尾段落\n\n'.repeat(60),
  );
  await writeFile(path.join(docsSub, '第二 章.md'), '# 第二章\n\n' + '占位段落\n\n'.repeat(60) + '## 目标标题\n\n' + '结尾段落\n\n'.repeat(60));
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    // 1. 简介页：AGENTS.md 相对图片经 /api/file/read 加载成功
    await page.goto(`${base}/raw/catbox/tabs/context/index.html?id=demo&lang=zh`);
    await page.waitForSelector('#levels details summary');
    await page.click('#levels details summary');
    await page.waitForFunction(() => {
      const img = document.querySelector('#levels .md img');
      return img && /\/api\/file\/read\?raw=1&path=/.test(img.getAttribute('src') || '') && img.complete && img.naturalWidth > 0;
    }, null, { timeout: 5000 });

    // 2. 打开 .catbox/docs/sub/说明.md：相对图片转 /api/file/read 且加载成功，#宽表 锚点生成 id 且点击滚到标题
    await page.click('#levels .chip:has-text("sub/说明")');
    await page.waitForFunction(() => {
      const img = document.querySelector('#doc-body img');
      return img && /\/api\/file\/read\?raw=1&path=.*chart\.png/.test(img.getAttribute('src') || '') && img.complete && img.naturalWidth > 0;
    }, null, { timeout: 5000 });
    assert.ok(await page.$('#doc-body #md-宽表'), '文档标题生成 md-宽表 id');
    await page.click('#doc-body a:has-text("跳到宽表")');
    const scrolled = await page.waitForFunction(() => {
      const h = document.querySelector('#doc-body #md-宽表');
      const top = h?.getBoundingClientRect().top;
      return top != null && top >= -2 && top < 200;
    }, null, { timeout: 3000 }).then(() => true, () => false);
    assert.equal(scrolled, true, '点击 [跳到宽表](#宽表) 滚动到对应标题');

    const atTarget = () => page.waitForFunction(() => {
      const top = document.querySelector('#doc-body #md-目标标题')?.getBoundingClientRect().top;
      return top != null && top >= -2 && top < 200;
    }, null, { timeout: 3000 });
    await page.click('#doc-body a:has-text("跳到第二章")');
    await atTarget();
    await page.click('#back');
    await page.click('#levels a:has-text("打开第二章")');
    await atTarget();

    // 3. 规范页：AGENTS.md 相对图片同样经 /api/file/read 加载成功
    await page.goto(`${base}/raw/catbox/tabs/context/index.html?id=demo&view=rules&lang=zh`);
    await page.waitForSelector('#rules-list details summary');
    const summaries = await page.$$('#rules-list details summary');
    for (const s of summaries) await s.click();
    await page.waitForFunction(() => {
      const img = document.querySelector('#rules-list .md img');
      return img && /\/api\/file\/read\?raw=1&path=.*cover\.png/.test(img.getAttribute('src') || '') && img.complete && img.naturalWidth > 0;
    }, null, { timeout: 5000 });
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('文件预览：点击 tel: 不发 /api/file/read 也不覆盖正文；404 显示找不到这个文件而非没连上', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-file-preview-'));
  const home = path.join(top, 'home'), chats = path.join(top, 'chats'), demo = path.join(chats, 'demo');
  await mkdir(path.join(demo, '.catbox'), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(demo, '.catbox', 'chat.json'), JSON.stringify({ id: 'demo', name: '演示' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'demo', dir: demo }]));
  const notePath = path.join(demo, 'contact.md');
  await writeFile(notePath, '# 联系\n\n拨打 [客服电话](tel:+14155550100) 或 [发邮件](mailto:hi@example.com)。\n\n[打开指南](guide.md#定位段落)\n');
  await writeFile(path.join(demo, 'guide.md'), '# 指南\n\n' + '占位段落\n\n'.repeat(60) + '## 定位段落\n\n' + '结尾段落\n\n'.repeat(60));
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const reads = [];
  page.on('request', req => { if (req.url().includes('/api/file/read')) reads.push(req.url()); });
  try {
    // 1. 预览 Markdown：点击 tel: 不发新的 /api/file/read，正文保持不变
    await page.goto(`${base}/raw/catbox/tabs/file/index.html?path=${encodeURIComponent(notePath)}&lang=zh`);
    await page.waitForSelector('#body .md a[href="tel:+14155550100"]');
    assert.equal(await page.getAttribute('#body .md a[href="tel:+14155550100"]', 'target'), '_top');
    const beforeCount = reads.length;
    // 拦截浏览器拉起外部 tel: 协议弹窗，但保留页面自身 click 逻辑是否误触发 openFile
    await page.evaluate(() => {
      const a = document.querySelector('#body .md a[href^="tel:"]');
      a.addEventListener('click', e => e.preventDefault());
    });
    await page.click('#body .md a[href="tel:+14155550100"]');
    assert.equal(reads.length, beforeCount, '点击 tel: 不触发 /api/file/read');
    assert.match(await page.textContent('#body'), /客服电话/, '点击 tel: 不覆盖正文');

    await page.click('#body a:has-text("打开指南")');
    await page.waitForFunction(() => {
      const top = document.querySelector('#body #md-定位段落')?.getBoundingClientRect().top;
      return top != null && top >= -2 && top < 200;
    }, null, { timeout: 3000 });

    // 2. 文件不存在（404）：显示「找不到这个文件」，不误报「没连上，稍后再试」
    const missingPath = path.join(demo, 'not-exist.md');
    await page.goto(`${base}/raw/catbox/tabs/file/index.html?path=${encodeURIComponent(missingPath)}&lang=zh`);
    await page.waitForSelector('#body .blank');
    assert.equal(await page.textContent('#body .blank'), '找不到这个文件');

    // 3. 英文界面下 404 正常翻译为 File not found
    await page.goto(`${base}/raw/catbox/tabs/file/index.html?path=${encodeURIComponent(missingPath)}&lang=en`);
    await page.waitForFunction(() => document.querySelector('#body .blank')?.textContent === 'File not found', null, { timeout: 3000 });
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('存 README 时别处刚改过：带上动笔时的 hash；没存上就说明白，字留着，点取消看到新的', ui, async () => {
  const { page, f, agree, close } = await open('about'), about = DOCS['/api/skills/about'], was = about.readme, sent = [];
  about.readme = { ...was, hash: 'h1' };
  await page.route('**/api/about/readme', r => { sent.push(r.request().postDataJSON()); about.readme = { ...was, text: '# 别处的', hash: 'h2' }; return r.fulfill({ status: 409, json: { error: '这份说明刚在别处改过，没存。你改的还在：先复制，点取消看新的再改' } }); });
  try {
    await page.reload();
    const at = page.frames().find(x => x.parentFrame()) || f;
    await at.click('#readme-edit-btn');
    await at.fill('#readme-ta', '我改的');
    const again = page.waitForResponse(r => r.url().includes('/api/skills/about'));
    await at.click('#readme-save');
    await at.waitForFunction(() => /别处改过/.test(document.getElementById('readme-err').textContent));
    assert.equal(sent[0].baseHash, 'h1');
    assert.equal(await at.inputValue('#readme-ta'), '我改的');
    await again; agree(true);
    await at.click('#readme-cancel');
    await at.waitForFunction(() => /别处的/.test(document.getElementById('readme').textContent) && !document.getElementById('readme').hidden);
  } finally { about.readme = was; await close(); }
});

test('文档没读到：新打开的说没连上、能重试；正看着的重读失败，内容留着；英文界面也是英文', ui, async () => {
  const { page, f, close } = await open('about');
  let bad = true, asked = 0;
  await page.route('**/api/context/doc?*', r => { asked++; return bad ? r.fulfill({ status: 500, json: { error: 'EIO' } }) : r.fallback(); });
  try {
    await f.click('#levels details summary');
    await f.click('#levels .chip:has-text("说明")');
    await f.waitForSelector('#doc-body .load-fail');
    assert.match(await f.textContent('#doc-body'), /没连上，稍后再试/);
    bad = false;
    await f.click('#doc-body .load-fail button');
    await f.waitForSelector('#doc-body a:has-text("别的")');
    bad = true; const was = asked;
    const failed = page.waitForResponse(r => r.url().includes('/api/context/doc?'));
    // 文件变了：页面收到 context 事件重读
    await page.evaluate(() => new BroadcastChannel('catbox-events').postMessage({ topic: 'context' }));
    await failed; assert.equal(asked, was + 1);
    // 再来一次事件：排在上一次重读后面，发出请求时上一次已经处理完
    const next = page.waitForRequest(r => r.url().includes('/api/context/doc?'));
    await page.evaluate(() => new BroadcastChannel('catbox-events').postMessage({ topic: 'context' }));
    await next;
    assert.ok(await f.isVisible('#doc-body a:has-text("别的")'), '正看着的没被关掉');
    await f.goto(f.url().replace(/lang=zh/, '') + (f.url().includes('?') ? '&' : '?') + 'lang=en');
    await f.click('#levels details summary');
    await f.click('#levels .chip:has-text("说明")');
    await f.waitForSelector('#doc-body .load-fail');
    assert.doesNotMatch(await f.textContent('#doc-body .load-fail'), /[\u4e00-\u9fff]/);
  } finally { await close(); }
});
