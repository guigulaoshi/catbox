// 对话页画 Agent 的回话：宽表在手机上左右滑、本机图片和文件链接（含 Windows 路径）、脚注、套着的代码块
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, chatStubs, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('手机上 Agent 回了一张列很多的表：每格不挤成一个字一行，整张表在自己里面左右滑，页面不横着溢出', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const table = '| ' + Array.from({ length: 10 }, (_, i) => `列名第${i}个`).join(' | ') + ' |\n|' + '---|'.repeat(10) + '\n| ' + Array.from({ length: 10 }, (_, i) => `数据${i}数据数据`).join(' | ') + ' |';
  const srv = await chatPageServer(chatStubs([{ k: 'ai', at: Date.now(), text: `看这个表：\n\n${table}` }]));
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(8000);
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('.ai table td');
    const got = await page.evaluate(() => ({ narrowest: Math.min(...[...document.querySelectorAll('.ai td, .ai th')].map(e => e.getBoundingClientRect().width)), font: parseFloat(getComputedStyle(document.querySelector('.ai td')).fontSize), page: document.documentElement.scrollWidth, scrolls: (t => t.scrollWidth > t.clientWidth)(document.querySelector('.ai .tblin')) }));
    assert.ok(got.narrowest >= got.font * 4, `每格至少四个字宽（最窄 ${got.narrowest}px）`);
    assert.equal(got.page, 390, '页面不横着溢出');
    assert.ok(got.scrolls, '表格自己左右滑');
  } finally { await page.close(); srv.close(); }
});

test('Agent 回话里的本机图片、文件路径带空格、括号或使用 file URL 编码：照样显示成图、点得开', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const plain = ['/tmp/my pics/Screen Shot 2026-01-02 at 10.00.00.png', '/tmp/shot (2).png', '/tmp/literal%20.png'];
  const image = '/tmp/封面 表%20.png', windows = 'C:/测试/图片.png';
  const uri = path => 'file://' + (path.startsWith('/') ? '' : '/') + encodeURI(path);
  const text = [
    ...plain.map((p, i) => `图${i}：![图${i}](${p})`),
    `[封面](${uri(image)}) · 3:4 封面：[另一张](/tmp/另一张.png)`,
    `![图片](${uri(windows)})`,
    '`' + uri(image) + '`',
    '文件：[报告](/tmp/my docs/年度 报告.pdf)',
    '```\n![别动](/tmp/a b.png)\n```',
  ].join('\n\n');
  const srv = await chatPageServer(chatStubs([{ k: 'ai', at: Date.now(), text }], async (req, res, p) => {
    if (p === '/term/api/agent/image') { res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'); }
  }));
  const page = await browser.newPage({ viewport: { width: 800, height: 900 } });
  page.setDefaultTimeout(8000);
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('.ai img.pic');
    const got = await page.$$eval('.ai img.pic', x => x.map(i => new URL(i.src).searchParams.get('path')));
    assert.deepEqual(got, [...plain, image, '/tmp/另一张.png', windows, image], 'file URL 解码一次，普通路径保留原样');
    assert.equal(await page.$eval('.ai a.filelink', a => a.dataset.file), '/tmp/my docs/年度 报告.pdf', '带空格的文件链接点得开');
    assert.match(await page.$eval('.ai pre', e => e.textContent), /!\[别动\]\(\/tmp\/a b\.png\)/, '代码块里的原样不动');
  } finally { await page.close(); srv.close(); }
});

test('Windows 上 Agent 回话里的本机图片、文件（C:\\… 或 C:/…，带不带 file://、有没有空格）：照样出图、点得开', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const pics = ['C:\\Users\\me\\Pictures\\shot.png', 'C:/Users/me/My Pictures/Screenshot 2026-01-02 100000.png', 'D:\\work\\图 (2).jpg'];
  const text = pics.map((p, i) => `图${i}：![图${i}](${p})`).join('\n\n') + '\n\n再一张：![图3](file:///C:/Users/me/a.png)\n\n文件：[报告](C:\\Users\\me\\Documents\\年度 报告.pdf)\n\n代码里的：`C:\\Users\\me\\b.png`';
  const srv = await chatPageServer(chatStubs([{ k: 'ai', at: Date.now(), text }], async (req, res, p) => {
    if (p === '/term/api/agent/image') { res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'); }
  }));
  const page = await browser.newPage({ viewport: { width: 800, height: 900 } });
  page.setDefaultTimeout(8000);
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('.ai img.pic');
    const got = await page.$$eval('.ai img.pic', x => x.map(i => new URL(i.src).searchParams.get('path')));
    assert.deepEqual(got, [...pics, 'C:/Users/me/a.png', 'C:\\Users\\me\\b.png']);
    assert.equal(await page.$eval('.ai a.filelink', a => a.dataset.file), 'C:\\Users\\me\\Documents\\年度 报告.pdf');
  } finally { await page.close(); srv.close(); }
});

test('Agent 回话里的脚注（[^1] 和底下的「[^1]: 来源」）：内容照样看得见，写成 [1]；代码里和没定义的 [^a-z] 不动', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const text = '结论见[^1]，正则 `[^a-z]` 和 [^a-z] 不动。\n\n```\n[^1]: 代码里的\n```\n\n[^1]: 第一条来源';
  const srv = await chatPageServer(chatStubs([{ k: 'ai', at: Date.now(), text }]));
  const page = await browser.newPage({ viewport: { width: 800, height: 900 } });
  page.setDefaultTimeout(8000);
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('.ai .aibody p');
    const body = await page.$eval('.ai .aibody', e => e.innerText);
    assert.match(body, /\[1\] 第一条来源/, '脚注内容在');
    assert.match(body, /结论见\[1\]，正则 \[\^a-z\] 和 \[\^a-z\] 不动/);
    assert.match(await page.$eval('.ai pre', e => e.textContent), /^\[\^1\]: 代码里的$/);
  } finally { await page.close(); srv.close(); }
});

test('Agent 回话里 ```` 套着 ``` 的代码块：里面的原样不动；HTML 注释不显示，同行脚注与加粗、HTML 块内脚注正常', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const text = '````markdown\n```js\n![别动](/tmp/a b.png) [^1]\n```\n````\n\n<!-- 写给自己的注释 -->\n\n<!-- a --> 中间可见 <!-- b -->**加粗**[^1]\n\n<div>块内[^1]</div>\n\n正文[^1] 与 `[^1]` 与 [^unknown]\n\n[^1]: 来源';
  const srv = await chatPageServer(chatStubs([{ k: 'ai', at: Date.now(), text }]));
  const page = await browser.newPage({ viewport: { width: 800, height: 900 } });
  page.setDefaultTimeout(8000);
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('.ai pre');
    assert.equal(await page.$eval('.ai pre', e => e.textContent), '```js\n![别动](/tmp/a b.png) [^1]\n```');
    const body = await page.$eval('.ai .aibody', e => e.innerText);
    assert.doesNotMatch(body, /注释/);
    assert.doesNotMatch(body, /<!--/);
    assert.doesNotMatch(body, /\\\[1\\\]/, '脚注不露反斜杠');
    assert.match(body, /中间可见\s*加粗\[1\]/);
    assert.equal(await page.$eval('.ai .aibody strong', e => e.textContent), '加粗');
    assert.match(body, /<div>块内\[1\]<\/div>/);
    assert.match(body, /正文\[1\] 与 \[\^1\] 与 \[\^unknown\]/);
    const copyStyle = await page.$eval('.ai .codebox .copybtn', e => { const s = getComputedStyle(e); return { opacity: s.opacity, boxShadow: s.boxShadow }; });
    assert.equal(copyStyle.opacity, '1', '代码块复制按钮底色不透明');
    assert.match(copyStyle.boxShadow, /7px 0px 0px 2px/, '代码块复制按钮右侧阴影遮住 7px 缝隙');
  } finally { await page.close(); srv.close(); }
});

test('表格和正文里的无属性 <br> 与 sup/sub/kbd 正常渲染，带属性标签和反引号里的 <br> 严格转义防 XSS', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const text = '| 离家 | 备注 |\n|---|---|\n| 5.7 mi<br>约 16 分钟 | H<sub>2</sub>O 与 m<sup>2</sup><br/>按 <kbd>⌘K</kbd> |\n| `<br>` | <br onclick="alert(1)"><script>window.__xss=1</script> |\n\n未闭合<s>后续不被划掉';
  const srv = await chatPageServer(chatStubs([{ k: 'ai', at: Date.now(), text }]));
  const page = await browser.newPage({ viewport: { width: 800, height: 700 } });
  page.setDefaultTimeout(8000);
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('.ai table td');
    const info = await page.evaluate(() => {
      const tds = [...document.querySelectorAll('.ai table td')];
      return {
        c0Text: tds[0].innerText,
        c0Br: tds[0].querySelectorAll('br').length,
        c0Size: tds[0].dataset.w,
        c1Sub: tds[1].querySelector('sub')?.textContent,
        c1Sup: tds[1].querySelector('sup')?.textContent,
        c1Kbd: tds[1].querySelector('kbd')?.textContent,
        c1Br: tds[1].querySelectorAll('br').length,
        c2Code: tds[2].querySelector('code')?.textContent,
        c2Br: tds[2].querySelectorAll('br').length,
        c3Text: tds[3].innerText,
        c3Br: tds[3].querySelectorAll('br').length,
        xss: !!window.__xss,
      };
    });
    assert.equal(info.c0Br, 1, '单元格 <br> 渲染为真实换行');
    assert.doesNotMatch(info.c0Text, /<br>/i, '不露出字面 <br>');
    assert.equal(info.c0Size, 's', '带 <br> 换行的短列按最长单行算宽');
    assert.equal(info.c1Sub, '2');
    assert.equal(info.c1Sup, '2');
    assert.equal(info.c1Kbd, '⌘K');
    assert.equal(info.c1Br, 1, '<br/> 同样渲染为换行');
    assert.equal(info.c2Code, '<br>', '反引号里的 `<br>` 原样显示');
    assert.equal(info.c2Br, 0);
    assert.equal(info.c3Br, 0, '带 onclick 属性的 <br> 必须转义不放行');
    assert.match(info.c3Text, /<br onclick="alert\(1\)">/);
    assert.equal(info.xss, false, '脚本绝不执行');
    assert.equal(await page.$$eval('.ai s', els => els.length), 0, '未闭合的 <s> 转回字面不划掉后续内容');
    assert.match(await page.$eval('.ai .aibody', e => e.innerText), /未闭合<s>后续不被划掉/);
  } finally { await page.close(); srv.close(); }
});

test('手机上左右滑着看一张宽表：滚到头也不顺带切栏；表已经在头上再滑、在正文上滑才切', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const table = '| ' + Array.from({ length: 5 }, (_, i) => `列${i}内容内容`).join(' | ') + ' |\n|' + '---|'.repeat(5) + '\n| ' + Array.from({ length: 5 }, (_, i) => `数据${i}数据`).join(' | ') + ' |';
  const srv = await chatPageServer(chatStubs([{ k: 'ai', at: Date.now(), text: '一段正文，下面是表：\n\n' + table }]));
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  try {
    // 像在外壳里：对话页装在框里，滑动发给上面
    await page.goto(`${srv.base}/term/chat?id=x&phone=1`);
    await page.evaluate(src => { document.documentElement.innerHTML = `<body style="margin:0"><iframe id="f" style="border:0;width:390px;height:844px" src="${src}"></iframe></body>`; window.__sw = []; addEventListener('message', e => { if (e.data?.catbox === 'swipe') window.__sw.push(e.data.dir); }); }, `${srv.base}/term/chat?id=x&phone=1`);
    const fr = await (await page.waitForSelector('#f')).contentFrame();
    await fr.waitForSelector('.ai .tblin');
    await fr.addStyleTag({ content: '#cover { display: none !important; }' });
    const cdp = await ctx.newCDPSession(page);
    const swipe = async (x, y) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - i * 25, y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      // 要切栏是松手那一下发的消息；同一个框发上来的消息按先后到，框里再发个探针，探针到了前面的就都到了
      await page.evaluate(() => { window.__probe = 0; addEventListener('message', function h(e) { if (e.data?.probe) { window.__probe = 1; removeEventListener('message', h); } }); });
      await fr.evaluate(() => new Promise(r => setTimeout(() => { window.top.postMessage({ probe: 1 }, '*'); r(); })));
      await page.waitForFunction(() => window.__probe === 1);
      return page.evaluate(() => window.__sw.splice(0));
    };
    // 只剩 120 像素没滚：手指划的 250 像素自己就够到头，不靠松手后的惯性（机器忙时没有惯性）
    const t = await fr.$eval('.ai .tblin', e => { e.scrollTo({ left: Math.max(0, e.scrollWidth - e.clientWidth - 120), behavior: 'instant' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width - 20, y: r.y + r.height / 2, room: e.scrollWidth - e.clientWidth - e.scrollLeft }; });
    assert.ok(t.room > 20, '右边还有没滚到的');
    assert.deepEqual(await swipe(t.x, t.y), [], '这一滑在滚表，滚到头也不切栏');
    await fr.waitForFunction(() => { const e = document.querySelector('.ai .tblin'); return e.scrollLeft + e.clientWidth >= e.scrollWidth - 2; });   // 下一滑要从头上开始
    assert.deepEqual(await swipe(t.x, t.y), ['next'], '表已经在头上，再滑才切栏');
    const p = await fr.$eval('.ai p', e => { const r = e.getBoundingClientRect(); return { x: r.x + r.width - 20, y: r.y + r.height / 2 }; });
    assert.deepEqual(await swipe(p.x, p.y), ['next'], '正文上滑照样切栏');
  } finally { await ctx.close(); srv.close(); }
});
