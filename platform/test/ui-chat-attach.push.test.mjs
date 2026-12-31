// 对话页的附件：断网没传上的连上了再传、服务器不收的说原因、读不了的当场说、HEIC 当图收、很长的粘贴转成文件
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, chatStubs, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('离线加附件：没传上去的连上了自动再传；按发送时有没传上的先再传，不悄悄扔掉只发字', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const sent = [];
  const srv = await chatPageServer(chatStubs([], async (req, res, p) => {
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; sent.push(JSON.parse(b).text); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
  }));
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
  const srv = await chatPageServer(chatStubs([]));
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
  const srv = await chatPageServer(chatStubs([], async (req, res, p) => {
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; sent.push(JSON.parse(b || '{}').text); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"ok":true}'); }
  }));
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

test('拖进来的 HEIC 照片：服务器转成 JPEG 当图收下，预览卡显示成图（不是文件卡）', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const srv = await chatPageServer(chatStubs([]));
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(8000);
  await page.route('**/term/api/file**', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ file: '/tmp/up/IMG_0001.jpg', name: 'IMG_0001.HEIC', kind: 'image' }) }));
  await page.route('**/term/api/agent/image**', r => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>' }));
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
  const srv = await chatPageServer(chatStubs([], async (req, res, p) => {
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; sent.push(JSON.parse(b).text); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
  }));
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
