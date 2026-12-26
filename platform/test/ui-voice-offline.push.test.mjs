// 离线说的话不丢：连不上电脑时录好的音留着、「识别中」一直亮，连上了再转成字放进输入框；离线时发送钮暗下来
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('离线录音：连上了再转文字，不丢；离线时发送钮暗着', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  let voiceCalls = 0;
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'x', name: 'x' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  // 麦克风换成一路静音的真音频流，录音机用浏览器自己的；顺带记下传入的约束以便断言关闭回声消除
  await ctx.addInitScript(() => { navigator.mediaDevices.getUserMedia = async opts => { window.__gumOpts = opts; const a = new AudioContext(), o = a.createOscillator(), d = a.createMediaStreamDestination(); o.connect(d); o.start(); return d.stream; }; });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const dialogs = [];
  page.on('dialog', d => { dialogs.push(d.message()); void d.dismiss().catch(() => {}); });
  let cut = true;
  // 转文字：先当断网，连上了才回字
  await page.route('**/term/api/voice**', r => { voiceCalls++; return cut ? r.abort('internetdisconnected') : r.fulfill({ contentType: 'application/json', body: JSON.stringify({ text: '地铁里说的' }) }); });
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('#mic');
    await page.evaluate(() => window.postMessage({ catbox: 'offline', on: true }, '*'));
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-offline'));
    assert.ok(Number(await page.$eval('#go', e => getComputedStyle(e).opacity)) < 0.5, '离线时发送钮暗着');
    await page.click('#mic');
    await page.waitForFunction(() => document.getElementById('mic').dataset.rec === '1');
    assert.deepEqual(await page.evaluate(() => window.__gumOpts), { audio: { echoCancellation: false } }, '录音关闭回声消除，避免 Android 切入通话模式');
    // 录到够长（太短的不送去转）：隔一会儿让录音机先交出录到的（rec、recChunks 是对话页的顶层变量），攒够 200 字节再停
    await page.waitForFunction(() => { if (rec?.state === 'recording') rec.requestData(); return recChunks.reduce((n, b) => n + b.size, 0) >= 200; }, null, { polling: 100 });
    await page.click('#mic');
    await page.waitForFunction(() => document.getElementById('mic').dataset.wait === '1');
    // 转文字那次连不上，录音收进 heldVoice 留着等连上：到这一步就是不会再自己放弃了
    await page.waitForFunction(() => heldVoice);
    assert.equal(await page.$eval('#mic', e => e.dataset.wait), '1', '连不上：一直在「识别中」，录音没扔');
    assert.equal(await page.inputValue('#text'), '');
    cut = false;
    await page.evaluate(() => window.postMessage({ catbox: 'offline', on: false }, '*'));
    await page.waitForFunction(() => document.getElementById('text').value.includes('地铁里说的'), null, { timeout: 5000 });
    assert.equal(await page.$eval('#mic', e => e.dataset.wait || ''), '', '转完了麦克风放开');
    assert.equal(voiceCalls, 2, '断网那次加连上后再转一次');
    assert.deepEqual(dialogs, [], '不弹「语音识别失败」');
    assert.equal(Number(await page.$eval('#go', e => getComputedStyle(e).opacity)), 1, '连上了发送钮亮回来');
  } finally { await ctx.close(); srv.close(); }
});

test('离线加附件：没传上去的连上了自动再传；按发送时有没传上的先再传，不悄悄扔掉只发字', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const sent = [];
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'x', name: 'x' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; sent.push(JSON.parse(b).text); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(8000);
  let cut = true, tries = 0;
  await page.route('**/term/api/file**', r => { tries++; return cut ? r.abort('internetdisconnected') : r.fulfill({ contentType: 'application/json', body: JSON.stringify({ file: '/tmp/up/票.pdf', kind: 'pdf' }) }); });
  const asked = [];
  page.on('request', r => { if (r.url().includes('/term/api/agent/send')) asked.push(r.url()); });
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('#filein', { state: 'attached' });
    await page.evaluate(() => window.postMessage({ catbox: 'offline', on: true }, '*'));
    await page.setInputFiles('#filein', { name: '票.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 票') });
    await page.waitForSelector('#pics .pic[data-bad]');
    const retryCard = await page.$eval('#pics .pic[data-bad]', e => ({ bad: e.dataset.bad, retry: e.dataset.retry || '', cursor: getComputedStyle(e).cursor }));
    assert.deepEqual(retryCard, { bad: '1', retry: '1', cursor: 'pointer' }, '断网失败卡片具备可重试标识与手型光标');
    // 断网一下子又好（外壳没判离线）：按发送先再传，还没传上就不发
    await page.evaluate(() => window.postMessage({ catbox: 'offline', on: false }, '*'));
    await page.waitForFunction(() => !document.querySelector('#pics .pic[data-wait]'));
    await page.fill('#text', '这是票');
    // 按发送：先再传一次附件（这次也没传上），发字的请求要发也是同一拍里发；等再传那次失败、卡片又标成没传上，再发个探针把前面要发的都数到
    const retried = page.waitForEvent('requestfailed', r => r.url().includes('/term/api/file'));
    await page.click('#go');   // 手机上回车是换行，点发送钮
    await retried;
    await page.waitForSelector('#pics .pic[data-bad]');
    await page.evaluate(() => fetch('/term/api/probe').then(r => r.text()));
    assert.deepEqual(asked, [], '附件没传上去：不只发字');
    assert.deepEqual(sent, [], '附件没传上去：不只发字');
    assert.equal(await page.$$eval('#pics .pic', l => l.length), 1, '附件还挂着');
    cut = false;
    await page.click('#go');   // 手机上回车是换行，点发送钮
    await page.waitForFunction(() => !document.querySelector('#pics .pic[data-bad], #pics .pic[data-wait]'));
    await page.click('#go');   // 手机上回车是换行，点发送钮
    for (let i = 0; i < 30 && !sent.length; i++) await page.waitForTimeout(100);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /这是票[\s\S]*\/tmp\/up\/票\.pdf/, '字和附件一起发出去');
    assert.ok(tries >= 3);
    // 本机或短时瞬断（未进入 offline=true）时，浏览器 online 事件也能自动补传失败附件
    cut = true;
    await page.setInputFiles('#filein', { name: '票2.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 票2') });
    await page.waitForSelector('#pics .pic[data-bad]');
    cut = false;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForFunction(() => !document.querySelector('#pics .pic[data-bad], #pics .pic[data-wait]'));
  } finally { await page.close(); srv.close(); }
});

test('附件服务器明说不收（太大）：说出原因、不再重传；没传上的卡片拿掉才能只发字', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'x', name: 'x' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(8000);
  const dialogs = []; page.on('dialog', d => { dialogs.push(d.message()); void d.dismiss().catch(() => {}); });
  let tries = 0;
  const uploads = [];
  page.on('request', r => { if (r.url().includes('/term/api/file')) uploads.push(r.url()); });
  await page.route('**/term/api/file**', r => { tries++; return r.fulfill({ status: 413, contentType: 'application/json', body: JSON.stringify({ error: '文件太大（最多 2 GB）' }) }); });
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('#filein', { state: 'attached' });
    await page.setInputFiles('#filein', { name: '视频.mp4', mimeType: 'video/mp4', buffer: Buffer.from('fake') });
    await page.waitForSelector('#pics .pic[data-bad]');
    const rejectedCard = await page.$eval('#pics .pic[data-bad]', e => ({ bad: e.dataset.bad, retry: e.dataset.retry || '', cursor: getComputedStyle(e).cursor, after: getComputedStyle(e, '::after').content, title: e.title }));
    assert.equal(rejectedCard.bad, '1');
    assert.equal(rejectedCard.retry, '', '413 拒收卡片不标可重试');
    assert.notEqual(rejectedCard.cursor, 'pointer', '413 拒收卡片不显示手型光标');
    assert.equal(rejectedCard.after, 'none', '413 拒收卡片不显示重试箭头');
    assert.match(rejectedCard.title, /文件太大/, '悬停提示出错原因');
    for (let i = 0; i < 20 && !dialogs.length; i++) await page.waitForTimeout(100);
    assert.deepEqual(dialogs, ['文件太大（最多 2 GB）'], '说出原因');
    await page.fill('#text', '看看这个');
    await page.click('#go');   // 手机上回车是换行，点发送钮
    // 要重传也是按发送那一拍里发出去的；再从页面发个探针，探针发出时前面要发的早该数到了
    await page.evaluate(() => fetch('/term/api/probe').then(r => r.text()));
    assert.equal(uploads.length, 1, '服务器明说不收的不再重传');
    assert.equal(tries, 1, '服务器明说不收的不再重传');
  } finally { await page.close(); srv.close(); }
});

test('拖进来的读不了（文件夹、选完被挪走的文件）：当场说，不加卡片、不当断网重传，照样能发字', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const sent = [];
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'x', name: 'x' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; sent.push(JSON.parse(b || '{}').text); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"ok":true}'); }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(8000);
  const dialogs = []; page.on('dialog', d => { dialogs.push(d.message()); void d.dismiss().catch(() => {}); });
  let tries = 0;
  await page.route('**/term/api/file**', r => { tries++; return r.abort('failed'); });
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('#text');
    await page.evaluate(() => {
      // 浏览器里拖进来的文件夹：有名字、有大小，一读就出错
      const f = new File(['x'.repeat(96)], '资料夹', { type: '' });
      f.slice = () => ({ arrayBuffer: () => Promise.reject(new DOMException('A requested file or directory could not be found', 'NotFoundError')) });
      const ev = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'dataTransfer', { value: { files: [f] } });
      document.querySelector('form').dispatchEvent(ev);
    });
    for (let i = 0; i < 20 && !dialogs.length; i++) await page.waitForTimeout(100);
    assert.deepEqual(dialogs, ['读不了这个文件（文件夹要先打成压缩包）']);
    // 空文件：说一声是空的，不悄悄当没拖
    await page.evaluate(() => {
      const ev = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'dataTransfer', { value: { files: [new File([], '空白.txt', { type: 'text/plain' })] } });
      document.querySelector('form').dispatchEvent(ev);
    });
    for (let i = 0; i < 20 && dialogs.length < 2; i++) await page.waitForTimeout(100);
    assert.equal(dialogs[1], '「空白.txt」是空的');
    assert.equal(await page.locator('#pics .pic').count(), 0, '不加卡片');
    assert.equal(tries, 0, '不往上传');
    await page.fill('#text', '只发字');
    await page.click('#go');   // 手机上回车是换行，点发送钮
    for (let i = 0; i < 30 && !sent.length; i++) await page.waitForTimeout(100);
    assert.deepEqual(sent, ['只发字'], '发送没被挡住');
  } finally { await page.close(); srv.close(); }
});

test('手机上 Agent 回了一张列很多的表：每格不挤成一个字一行，整张表在自己里面左右滑，页面不横着溢出', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const table = '| ' + Array.from({ length: 10 }, (_, i) => `列名第${i}个`).join(' | ') + ' |\n|' + '---|'.repeat(10) + '\n| ' + Array.from({ length: 10 }, (_, i) => `数据${i}数据数据`).join(' | ') + ' |';
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'x', name: 'x' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', at: Date.now(), text: `看这个表：\n\n${table}` }], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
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
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'x', name: 'x' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', at: Date.now(), text }], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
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
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'x', name: 'x' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', at: Date.now(), text }], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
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
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'x', name: 'x' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', at: Date.now(), text }], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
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
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'x', name: 'x' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', at: Date.now(), text }], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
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

test('手机上左右滑着看一张宽表：滚到头也不顺带切栏；表已经在头上再滑、在正文上滑才切', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const table = '| ' + Array.from({ length: 5 }, (_, i) => `列${i}内容内容`).join(' | ') + ' |\n|' + '---|'.repeat(5) + '\n| ' + Array.from({ length: 5 }, (_, i) => `数据${i}数据`).join(' | ') + ' |';
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'x', name: 'x' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', at: Date.now(), text: '一段正文，下面是表：\n\n' + table }], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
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

test('拖进来的 HEIC 照片：服务器转成 JPEG 当图收下，预览卡显示成图（不是文件卡）', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'x', name: 'x' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(8000);
  await page.route('**/term/api/file**', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ file: '/tmp/up/IMG_0001.jpg', name: 'IMG_0001.HEIC', kind: 'image' }) }));
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('#filein', { state: 'attached' });
    await page.setInputFiles('#filein', { name: 'IMG_0001.HEIC', mimeType: 'image/heic', buffer: Buffer.from('heic') });
    await page.waitForFunction(() => !document.querySelector('#pics .pic[data-wait]'));
    const src = await page.$eval('#pics .pic', b => b.querySelector('img')?.getAttribute('src') || b.className);
    assert.match(src, /api\/agent\/image.*IMG_0001\.jpg/, '转好的 JPEG 当图预览');
  } finally { await page.close(); srv.close(); }
});

test('粘贴整份日志这种很长的文字：转成文字文件当附件（一条最多 1 MB，原来发出去就被掐断、字退回框里什么也不说）；框里攒长了按发送也照转', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const sent = [], ups = [];
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'x', name: 'x' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; sent.push(JSON.parse(b).text); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(8000);
  await page.route('**/term/api/file**', async r => { const n = decodeURIComponent(r.request().headers()['x-file-name'] || ''); ups.push({ n, size: r.request().postDataBuffer()?.length || 0 }); return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ file: `/tmp/up/${ups.length}-${n}`, kind: 'file' }) }); });
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('#text');
    await page.focus('#text');
    await page.evaluate(() => {
      const dt = new DataTransfer(); dt.setData('text/plain', '日志一行\n'.repeat(40000));
      document.getElementById('text').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => document.querySelector('#pics .pic') && !document.querySelector('#pics .pic[data-wait]'));
    assert.equal(await page.$eval('#text', t => t.value), '', '长文字没塞进输入框');
    assert.equal(ups[0].n, '粘贴的文字.txt');
    assert.ok(ups[0].size > 256 * 1024, String(ups[0].size));
    await page.fill('#text', '看看这份日志');
    await page.click('#go');   // 手机上回车是换行，点发送钮
    await page.waitForFunction(() => !document.querySelector('#pics .pic'));
    for (let i = 0; i < 30 && !sent.length; i++) await page.waitForTimeout(100);
    assert.match(sent[0], /^看看这份日志\n（贴了一个文件：\/tmp\/up\/1-粘贴的文字\.txt）$/);
    // 短的粘贴照常进输入框
    await page.evaluate(() => {
      const dt = new DataTransfer(); dt.setData('text/plain', '短短一句');
      document.getElementById('text').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    assert.equal(ups.length, 1, '短的不转文件');
    // 框里本来就攒了很长一段：按发送转成文件再发
    await page.fill('#text', 'x'.repeat(300 * 1024));
    await page.click('#go');   // 手机上回车是换行，点发送钮
    for (let i = 0; i < 50 && sent.length < 2; i++) await page.waitForTimeout(100);
    assert.equal(ups.length, 2);
    assert.match(sent[1] || '', /^（贴了一个文件：\/tmp\/up\/2-粘贴的文字\.txt）$/);
  } finally { await page.close(); srv.close(); }
});
