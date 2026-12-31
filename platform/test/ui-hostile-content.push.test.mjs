// 外面来的内容（Agent 回复、计划、提问、权限原文、自己粘的字、各类 Markdown 页面）画成页面时：
// 不执行脚本、不长出带事件属性的元素、不长出 javascript: / data: / vbscript: 链接和能嵌东西的标签
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

const X = 'window.top.__pwn=(window.top.__pwn||0)+1';
const EVIL = [
  `<script>${X}</script>`, `<img src=x onerror="${X}">`, `<svg onload="${X}"></svg>`, `<iframe srcdoc="<script>parent.__pwn=1</script>"></iframe>`,
  `a <b onmouseover="${X}">b</b>`, `<!--><img src=x onerror="${X}">-->`, `<a href="javascript:${X}">x</a>`,
  `[x](javascript:${X})`, `[x](JaVaScRiPt:${X})`, `[x](<java\tscript:${X}>)`, `[x](javascript&colon;${X})`, `[x](&#106;avascript:${X})`,
  `[x](data:text/html,<script>${X}</script>)`, `[x](vbscript:msgbox)`, `<javascript:${X}>`, `![x](javascript:${X})`, `![x](data:image/svg+xml,<svg onload=${X}>)`,
  `![a"onerror="${X}](https://a.invalid/x.png)`, `[t](https://a.invalid/"onmouseover="${X} "t\\" onclick=\\"${X}")`, `https://a.invalid/"><img/src/onerror=${X}>`,
  `\`https://a.invalid/"><img src=x onerror=${X}>\``, `![p](/tmp/"onerror="${X}.png)`, `[f](file:///tmp/"><img src=x onerror=${X}>.txt)`,
  `[m](mailto:a@b.co?"onclick="${X})`, `[t](tel:+1"onclick="${X})`,
  `\`\`\`"><img src=x onerror=${X}>\ncode</pre><script>${X}</script>\n\`\`\``,
  `\`\`\`catbox-issue\ntitle: <img src=x onerror=${X}>\nproblem: "'><script>${X}</script>\n\`\`\``,
  `> quote "><img src=x onerror=${X}>`, `# <img src=x onerror=${X}>`, `| <img src=x onerror=${X}> | b |\n|---|---|\n| [x](javascript:${X}) | <svg onload=${X}> |`,
  `text[^a]\n\n[^a]: <img src=x onerror=${X}>`, `[ref][r]\n\n[r]: javascript:${X}`, `<h1><img src="javascript:${X}" onerror="${X}">t</h1>`,
  `<picture><source media="(prefers-color-scheme: dark)" srcset="x&quot;onerror=&quot;${X}"><img src="x&quot; onerror=&quot;${X}" alt='"><img src=x onerror=${X}>'></picture>`,
  `- [ ] <img src=x onerror=${X}>`, `[**a** <img src=x onerror=${X}>](https://a.invalid)`,
];
const scan = root => {
  const bad = [];
  for (const el of document.querySelectorAll(`${root} *`)) {
    if (el.matches('form.qownf')) continue;   // 平台自己的快捷回复输入框
    if (/^(SCRIPT|IFRAME|OBJECT|EMBED|META|LINK|BASE|STYLE|FORM)$/i.test(el.tagName)) bad.push(el.tagName);
    for (const a of el.attributes) {
      if (/^on/i.test(a.name)) bad.push(`${el.tagName} ${a.name}`);
      if (/^(href|src|action|srcset|xlink:href)$/i.test(a.name) && /^[\u0000- ]*(javascript|data|vbscript):/i.test(a.value.replace(/[\t\r\n]/g, ''))) bad.push(`${el.tagName} ${a.name}=${a.value.slice(0, 60)}`);
    }
  }
  return bad;
};

test('对话页：回复、计划、权限原文、提问、自己发的话里塞恶意内容，什么都不执行', { skip }, async () => {
  const items = [
    ...EVIL.map(text => ({ k: 'ai', text })),
    { k: 'ai', text: EVIL.join('\n\n') },
    ...EVIL.map(text => ({ k: 'me', text })),
    { k: 'me', text: `/x"><img src=x onerror=${X}> hi\n（贴了一张图：/tmp/"><img src=x onerror=${X}>.png）\n（贴了一个文件：/tmp/<svg onload=${X}>）` },
    ...EVIL.slice(0, 8).map(text => ({ k: 'note', text })),
    { k: 'tools', list: EVIL.slice(0, 6).map(t => `看 ${t}`), n: 6 },
    { k: 'ask', id: 'p1', kind: 'plan', title: EVIL[1], text: EVIL.join('\n\n'), options: [{ id: 'a', label: EVIL[1] }] },
    { k: 'ask', id: 'p2', kind: 'permission', title: `跑命令 ${EVIL[1]}`, text: EVIL.join('\n'), options: [{ id: 'a', label: EVIL[2] }] },
    { k: 'ask', id: 'q1', kind: 'question', questions: [{ header: EVIL[1], q: EVIL[2], options: [{ label: EVIL[1], desc: EVIL[0] }, { label: 'b' }] }] },
    { k: 'ask', id: 'q2', done: true, kind: 'question', questions: [{ q: EVIL[1], options: [] }] },
    { k: 'ai', text: `要哪个？\n\n1. ${EVIL[1]}\n2. [b](javascript:${X})` },
  ];
  // 对话页一次只画最后一小段：分批喂，每批都画得出来
  let batch = [];
  const srv = await chatPageServer(async (req, res, p) => {
    const json = v => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'k', name: EVIL[1] }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: batch, phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  const dialogs = [];
  page.on('dialog', d => { dialogs.push(d.message()); void d.dismiss(); });
  try {
    for (let from = 0; from < items.length; from += 10) {
      batch = items.slice(from, from + 10);
      await page.goto(`${srv.base}/term/chat?id=k&lang=zh`);
      await page.waitForFunction(n => document.querySelectorAll('#log .row').length >= n, batch.length);
      await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
      assert.deepEqual(await page.evaluate(scan, '#log'), [], `从第 ${from} 条起`);
      // 链接全点一遍：没有哪个点了会执行
      await page.evaluate(() => { window.open = () => null; for (const a of document.querySelectorAll('#log a')) { a.target = ''; if (/^(https?|tel|mailto):/i.test(a.getAttribute('href') || '')) a.addEventListener('click', e => e.preventDefault()); a.click(); } });
      assert.equal(await page.evaluate(() => window.__pwn || 0), 0, `从第 ${from} 条起`);
      assert.deepEqual(dialogs.filter(d => !d.includes('没能')), []);
    }
  } finally { await page.close(); srv.close(); }
});

test('文档类页面共用的 Markdown（技能、关于、规范、文件预览）和自媒体模板的 Markdown：恶意内容不执行', { skip }, async () => {
  // 自媒体模板没在（单独的平台仓库）：只验平台自己的
  const media = new URL('../../templates/media/media/', import.meta.url), withMedia = existsSync(media);
  const cup = withMedia ? readFileSync(new URL('web/md.js', media), 'utf8') : '';
  // 自媒体模板自己的对话页：它的 Markdown 写在 chat.js 里，截出那一段来用
  const own = withMedia ? readFileSync(new URL('platform/agent/chat.js', media), 'utf8') : '';
  const cut = own.slice(own.indexOf('const esc ='), own.indexOf("return out.join('');\n}") + "return out.join('');\n}".length);
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/blank') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html><body><div id="out"></div>'); }
  });
  const page = await browser.newPage();
  try {
    await page.goto(`${srv.base}/blank`);
    if (withMedia) { await page.addScriptTag({ content: cup }); await page.addScriptTag({ content: `${cut}\nwindow.ownMd = md;` }); }
    await page.evaluate(async list => {
      const { md, inline, fileImgUrl } = await import('/raw/catbox/tabs/context/md.js');
      const out = document.getElementById('out');
      for (const t of [...list, list.join('\n\n')]) {
        for (const html of [md(t), md(t, fileImgUrl('/tmp/"x'), { github: true }), inline(t), ...(window.ownMd ? [window.cupcatMarkdown(t), window.cupcatMarkdown(t, { img: alt => alt }), window.ownMd(t)] : [])]) {
          const d = document.createElement('div'); out.append(d); d.innerHTML = html;
        }
      }
    }, EVIL);
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
    assert.deepEqual(await page.evaluate(scan, '#out'), []);
    assert.equal(await page.evaluate(() => window.__pwn || 0), 0);
  } finally { await page.close(); srv.close(); }
});
