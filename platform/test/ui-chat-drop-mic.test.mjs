// 对话页 UI 细节回归：
// 1. 拖拽文件悬停 .say.drop .box 与 :focus-within 明显区分（虚线边框 + 浅暖底色，浅/深色均生效）
// 2. 麦克风无设备 NotFoundError / DevicesNotFoundError 给出中英文专属提示，不误报被别的应用占着
// 3. 多附件预览芯片 #pics 间距足够，文档芯片右上角 × 不紧贴相邻缩略图左缘
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = rel => readFileSync(path.join(plat, rel), 'utf8');

const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

test('静态守护：拖拽虚线暖底、附件芯片间距与无麦克风中英文词条', () => {
  const css = read('lib/agent/chat.css');
  assert.match(css, /\.say\.drop \.box\s*\{[^}]*border-style:\s*dashed[^}]*background:\s*color-mix\(/, '.say.drop .box 应有虚线边框与浅暖底色');
  const gapMatch = /\.say \.pics\s*\{[^}]*gap:\s*(\d+)px/.exec(css);
  assert.ok(gapMatch && Number(gapMatch[1]) >= 12, `.say .pics 的 gap 应 >= 12px（当前：${gapMatch?.[1] ?? '未匹配'}）`);

  const i18n = read('web/i18n.js');
  assert.match(i18n, /'没找到可用的麦克风设备':\s*'No microphone found'/, 'i18n.js 应包含无麦克风英文翻译');
});

test('真实渲染：拖拽悬停样式、附件芯片间距与 NotFoundError 中英文提示', { skip }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    const json = body => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'demo', name: '演示' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', text: '你好' }], phase: 'done', now: Date.now() })}\n\n`);
      return;
    }
  });

  const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } });
  const page = await ctx.newPage();
  const dialogs = [];
  page.on('dialog', async d => { dialogs.push(d.message()); await d.dismiss(); });

  try {
    // 1. 中文模式：拖拽样式 + 附件间距 + NotFoundError / DevicesNotFoundError
    await page.goto(`${srv.base}/term/chat?id=demo&lang=zh`);
    await page.waitForSelector('#text');

    // 聚焦输入框后再进入 .say.drop，对比浅色与深色模式
    for (const mode of ['light', 'dark']) {
      await page.evaluate(m => {
        if (m === 'dark') document.documentElement.setAttribute('data-mode', 'dark');
        else document.documentElement.removeAttribute('data-mode');
        document.querySelector('.say').classList.remove('drop');
        document.getElementById('text').focus();
      }, mode);
      const focused = await page.$eval('.say .box', el => {
        const s = getComputedStyle(el);
        return { style: s.borderTopStyle, bg: s.backgroundColor };
      });
      await page.evaluate(() => document.querySelector('.say').classList.add('drop'));
      const dropped = await page.$eval('.say .box', el => {
        const s = getComputedStyle(el);
        return { style: s.borderTopStyle, bg: s.backgroundColor };
      });
      assert.equal(focused.style, 'solid', `${mode} 仅聚焦时应为实线边框`);
      assert.equal(dropped.style, 'dashed', `${mode} 拖拽悬停时应为虚线边框`);
      assert.notEqual(dropped.bg, focused.bg, `${mode} 拖拽悬停时底色应与仅聚焦态明显区分`);
    }
    await page.evaluate(() => {
      document.documentElement.removeAttribute('data-mode');
      document.querySelector('.say').classList.remove('drop');
    });

    // 2. 多附件芯片：文档芯片右上角 × 与相邻缩略图左缘间距 >= 6px
    const chipGap = await page.evaluate(() => {
      const pics = document.getElementById('pics');
      pics.hidden = false;
      pics.innerHTML =
        '<div class="pic doc"><span class="badge">PDF</span><span class="fname">report.pdf</span><button class="x" type="button" aria-label="拿掉"></button></div>' +
        '<div class="pic"><img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><button class="x" type="button" aria-label="拿掉"></button></div>';
      const xRect = pics.querySelector('.pic.doc .x').getBoundingClientRect();
      const nextRect = pics.querySelectorAll('.pic')[1].getBoundingClientRect();
      return nextRect.left - xRect.right;
    });
    assert.ok(chipGap >= 6, `文档芯片右上角 × 与右侧缩略图左缘间距应 >= 6px，实际为 ${chipGap.toFixed(1)}px`);

    // 3. 麦克风无设备错误（NotFoundError / DevicesNotFoundError）
    for (const errName of ['NotFoundError', 'DevicesNotFoundError']) {
      dialogs.length = 0;
      await page.evaluate(name => {
        if (typeof window.MediaRecorder === 'undefined') window.MediaRecorder = class {};
        const err = Object.assign(new Error('Requested device not found'), { name });
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: { getUserMedia: async () => { throw err; } },
        });
      }, errName);
      await page.click('#mic');
      await page.waitForFunction(() => true);
      for (let i = 0; i < 20 && !dialogs.length; i++) await page.waitForTimeout(25);
      assert.deepEqual(dialogs, ['没找到可用的麦克风设备'], `${errName} 中文提示应准确`);
    }

    // 4. 英文模式：NotFoundError 提示翻译为 No microphone found
    dialogs.length = 0;
    await page.goto(`${srv.base}/term/chat?id=demo&lang=en`);
    await page.waitForSelector('#mic');
    await page.evaluate(() => {
      if (typeof window.MediaRecorder === 'undefined') window.MediaRecorder = class {};
      const err = Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' });
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: async () => { throw err; } },
      });
    });
    await page.click('#mic');
    for (let i = 0; i < 20 && !dialogs.length; i++) await page.waitForTimeout(25);
    assert.deepEqual(dialogs, ['No microphone found'], 'NotFoundError 英文提示应准确');
  } finally {
    await ctx.close();
    srv.close();
  }
});
