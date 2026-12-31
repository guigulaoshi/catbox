// 正文里的公式：各种写法认得出来，金额、环境变量、代码里的不误认；没载好先显示原文，写错的一直显示原文；对话页和文档页同一份
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

await import('../web/vendor/marked.umd.js');
await import('../web/math.js');
await import('../web/vendor/marked-katex-extension.umd.js');
const src = await readFile(new URL('../lib/agent/chat.js', import.meta.url), 'utf8');
const chatMd = new Function('q', 'window', `${src.slice(src.indexOf('const esc ='), src.indexOf('// —— 复制按钮'))}; return md;`)('?id=p', globalThis);
const plain = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
// 认出来的公式：[公式, 是不是独立一行]
const found = t => [...chatMd(t).matchAll(/class="math( block)?"[^>]*? data-tex="([^"]*)"/g)].map(m => [plain(m[2]), !!m[1]]);

test('认得出的写法：行内、独立一行、环境、math 代码块；反斜杠、下划线、星号原样留着', () => {
  assert.deepEqual(found('质能 $E=mc^2$，和 \\(a_1*b_2*c\\)。'), [['E=mc^2', false], ['a_1*b_2*c', false]]);
  assert.deepEqual(found('$x$ 和 $1$'), [['x', false], ['1', false]]);
  assert.deepEqual(found('先看：\n$$\n\\frac{a}{b} \\\\\n- c_1\n$$\n再看'), [['\\frac{a}{b} \\\\\n- c_1', true]]);
  assert.deepEqual(found('\\[\\sum_{i=1}^n i\\]'), [['\\sum_{i=1}^n i', true]]);
  assert.deepEqual(found('得到 \\[x=1\\] 所以 $$y=2$$。'), [['x=1', true], ['y=2', true]]);
  assert.deepEqual(found('\\begin{align}a&=b\\\\c&=d\\end{align}'), [['\\begin{align}a&=b\\\\c&=d\\end{align}', true]]);
  assert.deepEqual(found('```math\nx^2\n```'), [['x^2', true]]);
  assert.deepEqual(found('1. 第一步：\n   $$x_1$$\n2. 第二步 $y_1$\n\n> 引用 $z_1$\n\n| a | b |\n|---|---|\n| $p_1$ | 2 |'), [['x_1', true], ['y_1', false], ['z_1', false], ['p_1', false]]);
  assert.deepEqual(found('$速度=\\frac{路程}{时间}$ 和 $x=\\text{很大，真的}$，$$\\text{面积}=ab$$'), [['速度=\\frac{路程}{时间}', false], ['x=\\text{很大，真的}', false], ['\\text{面积}=ab', true]]);
  assert.deepEqual(found('$$路程=速度\\times 时间$$'), [['路程=速度\\times 时间', true]]);
  assert.deepEqual(found('$(a+b)$ 乘 $(c+d)$，$n$-$m$'), [['(a+b)', false], ['(c+d)', false], ['n', false], ['m', false]]);
  const html = chatMd('前 $a_1$ 中 **粗** 后 $b<c$');
  assert.match(html, /<strong>粗<\/strong>/);
  assert.match(html, /data-tex="b&lt;c"/);
  assert.doesNotMatch(html, /<em>/);
});

test('不误认：金额、环境变量、转义的 $、当普通括号用的、没收尾的、代码里的', () => {
  for (const t of ['从 $5 涨到 $10', '价格 $5-$10', '餐厅甲（$$）和餐厅乙（$$）都在步行范围内', '甲店 $$ · 乙店 $$ · 丙店 $$$', '$$ · 乙店 $$', '| 店 | 价位 |\n|---|---|\n| 甲 | $$ / $$$ |', '把 ${HOST}:${PORT} 换成你的', '再跑 $(npm bin)/$(cmd)', '${SRC}_${VER}.zip', '"${a}" "${b}"', '$(date +%F)_$(hostname)', '$$HOME 和 $$USER', '赚了$很多$钱', '见 \\[1-3\\] 条', '\\(2020-2021\\) 学年', '参考 \\[a_b\\] 一节', '$5，后来$6', '$5/月、$8/年', '$5万和$', 'US$5 和 HK$6', 'echo $PATH:$HOME', '$HOME 和 $PATH', '\\$a\\$', '共 $ 3 $', '\\(见附件\\)', '\\[注\\]', '\\[1\\]', '`$x$` 和 `\\(a_1\\)`', '```\n$$x$$\n```', '```latex\nx^2\n```', '$$没收尾\n\n下一段 a_1', '只有一个 $x']) assert.deepEqual(found(t), [], t);
  assert.match(chatMd('从 $5 涨到 $10'), /<p>从 \$5 涨到 \$10<\/p>/);
  assert.match(chatMd('\\[注\\] 和 \\$3'), /<p>\[注\] 和 \$3<\/p>/);
});

test('对话页：先显示原文、载好了就地换上，宽的自己横着滚；写错的显示原文，公式里的链接不生效；没公式不载入', { skip }, async () => {
  const items = [{ k: 'ai', text: '没有公式，$5 而已', at: 1 }];
  let push;
  const srv = await chatPageServer((req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      push = o => res.write(`data: ${JSON.stringify(o)}\n\n`);
      push({ op: 'reset', items, phase: 'idle', now: Date.now() });
    }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } }), asked = [];
  let open;
  const held = new Promise(r => { open = r; });
  page.on('request', r => { if (/vendor\/katex\//.test(r.url())) asked.push(r.url()); });
  await page.route('**/katex.min.js', async r => { await held; await r.continue(); });
  try {
    await page.goto(`${srv.base}/term/chat?id=m`);
    await page.waitForSelector('.ai');
    assert.deepEqual(asked, []);
    const wide = `$$${Array.from({ length: 40 }, (_, i) => `x_{${i}}`).join('+')}$$`;
    push({ op: 'put', i: 1, item: { k: 'ai', at: 2, text: `行内 $\\frac{1}{2}$\n\n${wide}\n\n写错 $\\nosuch{x}$ 和 $\\href{javascript:alert(1)}{x_1}$，还有 $4085550138+x_1$` } });
    await page.waitForSelector('.math[data-raw]');
    assert.equal(await page.textContent('.math'), '$\\frac{1}{2}$', '没载好先显示原文');
    open();
    await page.waitForSelector('.math:not([data-raw]) .katex');
    const got = await page.evaluate(() => {
      const block = document.querySelector('.math.block');
      return { drawn: document.querySelectorAll('.math .katex').length, raw: [...document.querySelectorAll('.math[data-raw]')].map(x => x.textContent), frac: !!document.querySelector('.math .mfrac'), fits: document.documentElement.scrollWidth <= innerWidth, scrolls: block.scrollWidth > block.clientWidth, links: document.querySelectorAll('.math a').length };
    });
    assert.deepEqual(got, { drawn: 4, raw: ['$\\nosuch{x}$'], frac: true, fits: true, scrolls: true, links: 0 });
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-math.png` });
    // 载好以后来的直接就是画好的
    push({ op: 'put', i: 2, item: { k: 'ai', at: 3, text: '再来 $q_9$' } });
    await page.waitForSelector('.math[data-tex="q_9"]');
    assert.equal(await page.evaluate(() => !!document.querySelector('.math[data-tex="q_9"] .katex')), true);
  } finally { await page.close(); srv.close(); }
});

test('样式没载到不拿来排：一直显示原文，下一次画到公式时连样式一起重取', { skip }, async () => {
  let push;
  const srv = await chatPageServer((req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      push = o => res.write(`data: ${JSON.stringify(o)}\n\n`);
      push({ op: 'reset', items: [{ k: 'ai', text: '式子 $\\frac{1}{2}$', at: 1 }], phase: 'idle', now: Date.now() });
    }
  });
  const page = await browser.newPage();
  let cut = true, js = 0;
  page.on('response', r => { if (/katex\.min\.js/.test(r.url())) js++; });
  await page.route('**/katex.min.css', r => (cut ? r.abort() : r.continue()));
  try {
    await page.goto(`${srv.base}/term/chat?id=m`);
    await page.waitForFunction(() => document.querySelector('.math[data-raw]') && globalThis.katex?.version && !document.querySelector('script[src*="katex.min.js"]'));
    assert.deepEqual([js, await page.textContent('.math')], [1, '$\\frac{1}{2}$']);
    cut = false;
    push({ op: 'put', i: 1, item: { k: 'ai', at: 2, text: '再来 $q_9$' } });
    await page.waitForFunction(() => document.querySelectorAll('.math .katex').length === 2 && !document.querySelector('.math[data-raw]'));
  } finally { await page.close(); srv.close(); }
});

test('文档和文件预览用同一份规则', async () => {
  const { md } = await import('../tabs/context/md.js');
  const html = md('式子 $a_1$，价格 $5 到 $6');
  assert.equal([...html.matchAll(/class="math"/g)].length, 1);
  assert.match(html, /价格 \$5 到 \$6/);
});
