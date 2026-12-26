// 「系统 › 文档」里点链接：相对路径在整个 App 上弹出来看，网址、邮件、电话开新窗口交给系统，框自己不跳走；
// 改 README 时输入法按 Esc 只取消候选，改过没存的按 Esc、换语言先问
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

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
