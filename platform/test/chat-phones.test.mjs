// 对话里的电话号码：认得出、点得开；订单号、日期、版本、端口、网址和代码里的不认。安卓、桌面点了交给系统
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url))), read = f => readFile(path.join(plat, f), 'utf8');
const src = await read('lib/agent/chat.js');
const [from, to] = [src.indexOf('// phones:begin'), src.indexOf('// phones:end')];
assert.ok(from >= 0 && to > from, 'chat.js 里认号码那一段要用 phones:begin / phones:end 圈着');
const phonesIn = new Function(`${src.slice(from, to)}; return phonesIn;`)();
const tels = s => phonesIn(s).map(x => x.tel);
const browser = await openBrowser();
test.after(() => browser?.close());

test('各种写法的电话都认得出', () => {
  for (const [s, want] of [
    ['酒店 +1 905-555-0141，直接打', '+19055550141'], ['打 (905) 555-0138。', '9055550138'], ['1-800-555-0199', '18005550199'], ['905.555.0141', '9055550141'], ['电话：905 555 0141', '9055550141'],
    ['+1 (905) 555-0141', '+19055550141'], ['+86 138 0000 0000', '+8613800000000'], ['+44 20 7946 0958', '+442079460958'], ['+19055550141', '+19055550141'],
    ['手机13800000000（微信同号）', '13800000000'], ['138-0000-0000', '13800000000'], ['010-55550000', '01055550000'], ['0755-5555000', '07555555000'], ['010-5555 0000', '01055550000'], ['400-555-0000', '4005550000'],
    ['Booking desk phone: 905-555-0141', '9055550141'],
    // 别国国内写法
    ['客服 03-5550-1234。', '0355501234'], ['06-5550-1234', '0655501234'], ['(03) 5550-1234', '0355501234'], ['075-555-0123', '0755550123'], ['0774-55-0123', '0774550123'], ['04992-5-0123', '0499250123'], ['0120-555-012', '0120555012'], ['090-5550-1234', '09055501234'],
    ['020 7946 0958', '02079460958'], ['0161 496 0123', '01614960123'], ['07700 900123', '07700900123'], ['打 01 99 00 12 34', '0199001234'], ['(02) 5550 1234', '0255501234'], ['0491 570 156', '0491570156'],
    ['02-5550-1234', '0255501234'], ['02-555-0123', '025550123'], ['02-2012-3456', '0220123456'],
  ]) assert.deepEqual(tels(s), [want], s);
  assert.deepEqual(tels('前台 905-555-0141、客房 905-555-0142'), ['9055550141', '9055550142']);
});

test('别的数字不认', () => {
  for (const s of ['2026-12-24 22:10', '2026.12.24', '12/24/2026', '订单号 13800000000', '订单：905-555-0141', 'Order #905-555-0141', 'confirmation number: 905-555-0141', '9055550141', '192.168.68.58', '127.0.0.1:4500', 'v1.800.555.0199', '版本 26.13.1', '1798179355327', '114-5678901-2345678', '$905 555 0141', '905-555-01412', 'id=905-555-0141', '12.13800000000', '6222 0000 0000 0000', '110101 19900101 0000', '+100', '2024 555 1234 5678',
    '01-02-2026', '05-12-2026 10:30', '05 2026 1234', '05-2026-0001', '01-2024-3456', '09:30 10:45', '09 30 10 45', '01 02 03 04 05', '05 06 07 08 09', '2019-2020', '01.02.03.04.05', '08.15.30.22', '03.1234.5678', '订单号 03-5550-1234', '确认号：0120-555-012', 'ref 020 7946 0958', '¥03-5550-1234', 'XL-03-5550-1234', '03-5550-12345', '03-5550 1234', '0123-4567-89012', '0355501234', '00 12 34 56 78', '第 03 1234 号', 'id=06-5550-1234'])
    assert.deepEqual(tels(s), [], s);
});

test('对话页：回复和自己说的话里点得开，代码、网址、已有链接里的不动；tel: 链接不被滤掉', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const items = [{ k: 'me', text: '帮我打 905-555-0141', at: 1 }, { k: 'ai', at: 2, text: '前台 **(905) 555-0138**，[拨号](tel:+1-905-555-0141)，`905-555-0199`，https://x.test/905-555-0177\n\n| 谁 | 电话 |\n|---|---|\n| 甲 | 1-800-555-0199 |\n\n[坏的](tel:javascript) [空号](tel:---)' }, { k: 'me', text: '邮箱 a.b@x.test，git@host.test:repo 不是', at: 3 }, { k: 'ai', at: 4, text: '写信到 hi@x.test 或 [客服](mailto:help@x.test?cc=ops@x.test)，去 [1 Main St](https://www.google.com/maps/search/?api=1&query=1%20Main%20St)' }];
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=x&phone=1&lang=zh`);
    await page.waitForFunction(() => document.querySelectorAll('#log a[href^="tel:"]').length >= 4);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#log a[href^="tel:"]')].map(a => [a.getAttribute('href'), a.textContent, a.target])), [['tel:9055550141', '905-555-0141', '_top'], ['tel:9055550138', '(905) 555-0138', '_top'], ['tel:+19055550141', '拨号', '_top'], ['tel:18005550199', '1-800-555-0199', '_top']]);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#log a[href^="mailto:"]')].map(a => [a.getAttribute('href'), a.target])), [['mailto:a.b@x.test', '_top'], ['mailto:hi@x.test', '_top'], ['mailto:help@x.test?cc=ops@x.test', '_top']]);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#log a[href*="/maps/"]')].map(a => [a.textContent, a.target])), [['1 Main St', '_blank']]);
  } finally { await page.close(); srv.close(); }
});

test('安卓：嵌着的页面里点电话也拉起拨号盘；桌面交给系统', async () => {
  const java = await read('android/src/local/catbox/workbench/MainActivity.java');
  const over = java.slice(java.indexOf('shouldOverrideUrlLoading')), sub = over.indexOf('scheme.matches("tel|mailto|geo")');
  assert.ok(sub > 0 && sub < over.indexOf('ours(u.toString())'), '要在「不是顶层就放行」之前');
  for (const h of ['maps.app.goo.gl', 'maps.google.com', 'www.google.com']) assert.ok(java.slice(java.indexOf('isGoogleMaps(Uri u)')).includes(`"${h}"`));
  assert.match(java, /new Intent\(Intent\.ACTION_DIAL, url\)/);
  const { openExternal } = await import('../app/os-shell.mjs');
  const got = []; for (const u of ['tel:+19055550141', 'mailto:a@b.test', 'javascript:alert(1)', 'file:///etc/passwd']) openExternal(u, { openExternal: async x => { got.push(x); } });
  assert.deepEqual(got, ['tel:+19055550141', 'mailto:a@b.test']);
});
