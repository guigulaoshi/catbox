// 对话里的回车键：电脑上不管窗口多窄都发送，触屏设备换行；设置里能改，改了当场生效、只管这台设备
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

test('默认：窄窗口的电脑回车发送、触屏换行；选过的照选的；Shift+回车总换行，Ctrl+回车总发送', { skip }, async () => {
  const sent = [];
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', text: '在', at: 1 }], phase: 'idle', now: Date.now() })}\n\n`); }
    if (p === '/term/api/agent/send') { let s = ''; for await (const d of req) s += d; sent.push(JSON.parse(s).text); }
  });
  const say = async (page, word, key) => { await page.fill('#text', word); await page.press('#text', key); };
  try {
    for (const [name, opt, sends] of [['窄窗口的电脑', { viewport: { width: 420, height: 800 } }, true], ['触屏', { viewport: { width: 1100, height: 800 }, hasTouch: true, isMobile: true }, false]]) {
      const ctx = await browser.newContext(opt), page = await ctx.newPage();
      try {
        await page.goto(`${srv.base}/term/chat?id=e`); await page.waitForSelector('.ai');
        assert.equal(await page.getAttribute('#text', 'enterkeyhint'), sends ? 'send' : 'enter', name);
        const check = async on => {
          sent.length = 0;
          await say(page, '甲', 'Shift+Enter'); assert.equal(await page.inputValue('#text'), '甲\n', `${name}：Shift+回车换行`);
          await say(page, '乙', 'Enter');
          if (on) await page.waitForFunction(() => !document.getElementById('text').value); else assert.equal(await page.inputValue('#text'), '乙\n', `${name}：换行`);
          await say(page, '丙', 'Control+Enter'); await page.waitForFunction(() => !document.getElementById('text').value);
          await page.evaluate(() => fetch('/api/ping').then(r => r.text()));
          assert.deepEqual(sent.map(x => x.trim()), on ? ['乙', '丙'] : ['丙'], name);
        };
        await check(sends);
        // 别的页（设置）改了：这一页当场跟上
        const other = await ctx.newPage(); await other.goto(`${srv.base}/raw/catbox/lib/agent/chat.css`); await other.evaluate(v => localStorage.setItem('catbox.enter', v), sends ? 'newline' : 'send');
        await page.waitForFunction(v => document.getElementById('text').getAttribute('enterkeyhint') === v, sends ? 'enter' : 'send'); await check(!sends);
      } finally { await ctx.close(); }
    }
  } finally { srv.close(); }
});

test('设置 › 通用能选，中英文都有；重开还记得', { skip }, async () => {
  const s = await shellBox([]), page = await browser.newPage({ viewport: { width: 700, height: 900 } });
  const on = () => page.$eval('#enterkey [aria-checked="true"]', b => b.textContent);
  try {
    await page.goto(`${s.base}/raw/catbox/tabs/settings/index.html?lang=zh`); await page.waitForSelector('#enterkey .pill'); assert.equal(await on(), '发送');
    await page.click('#enterkey .pill >> text=换行'); assert.equal(await on(), '换行');
    await page.goto(`${s.base}/raw/catbox/tabs/settings/index.html?lang=en`); await page.waitForFunction(() => document.querySelector('#enterkey [aria-checked="true"]')?.textContent === 'New line');
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-enter.png` });
  } finally { await page.close(); await s.close(); }
});
