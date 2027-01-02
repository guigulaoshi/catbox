// 中栏很窄（拖到最窄、平板竖屏的三栏）：输入框底下那颗模型按钮（连额度圈和生图那一截）不撑出去压住话筒和发送
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, chatStubs, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('中栏很窄：模型按钮缩在自己那块里，模型名省略，不压住话筒', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'x', name: 'x' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  // 电脑上（外壳宽）只是中栏窄：窗口给宽的，页面本身压到 320
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('#text');
    await page.addStyleTag({ content: 'html { width: 320px; overflow-x: hidden; }' });
    await page.evaluate(() => {
      const d = { catbox: 'tune', agent: 'claude', model: 'opus', effort: 'medium', tunes: {},
        models: [{ agent: 'claude', model: 'opus', name: 'Opus', group: 'Claude', efforts: ['medium', 'high'] }],
        image: { agent: 'codex', name: 'Codex', options: [{ agent: 'codex', name: 'Codex' }] } };
      window.dispatchEvent(new MessageEvent('message', { data: d, source: window.parent }));
      window.dispatchEvent(new MessageEvent('message', { data: { catbox: 'usage', agent: 'claude', model: 'opus', windows: [{ key: 'five', label: '5 小时', left: 60, resetAt: Date.now() + 3600e3 }] }, source: window.parent }));
    });
    await page.waitForSelector('#model-btn .plabel');
    const got = await page.evaluate(() => {
      const r = s => document.querySelector(s).getBoundingClientRect();
      const btn = r('#model-btn'), mic = r('#mic'), under = r('.under');
      const parts = [...document.querySelectorAll('#model-btn > *')].filter(e => e.getClientRects().length).map(e => Math.round(e.getBoundingClientRect().right));
      return { btnRight: Math.round(btn.right), underRight: Math.round(under.right), micLeft: Math.round(mic.left), partsRight: Math.max(...parts) };
    });
    assert.ok(got.btnRight <= got.underRight + 1, `按钮不超出自己那块：${JSON.stringify(got)}`);
    assert.ok(got.partsRight <= got.micLeft, `按钮里的东西不压住话筒：${JSON.stringify(got)}`);
  } finally { await page.close(); srv.close(); }
});

test('327px 宽桌面对话页：切到精简模型胶囊显示短模型名，与 + 同行不折行、不压住话筒且可正常打开选择器', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (p === '/host-narrow') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><meta charset="utf-8"><body style="margin:0"><iframe id="f" src="/term/chat?id=x" style="width:327px;height:680px;border:0;display:block"></iframe></body>');
    }
    if (p === '/api/chat/list') return json({ chats: [{ id: 'x', name: 'x' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  try {
    await page.goto(`${srv.base}/host-narrow`);
    const frame = page.frameLocator('#f');
    await frame.locator('#text').waitFor();
    await page.evaluate(() => {
      const w = document.getElementById('f').contentWindow;
      const d = {
        catbox: 'tune', agent: 'claude', model: 'opus', effort: 'medium', tunes: {},
        models: [{ agent: 'claude', model: 'opus', name: 'Opus', group: 'Claude', efforts: ['medium', 'high'] }],
        image: { agent: 'codex', name: 'Codex', options: [{ agent: 'codex', name: 'Codex' }] },
      };
      w.postMessage(d, '*');
      w.postMessage({ catbox: 'usage', agent: 'claude', model: 'opus', windows: [{ key: 'five', label: '5 小时', left: 60, resetAt: Date.now() + 3600e3 }] }, '*');
    });
    await frame.locator('#mmodel .mlabel').waitFor();
    const got = await page.evaluate(() => {
      const doc = document.getElementById('f').contentDocument;
      const r = s => doc.querySelector(s).getBoundingClientRect();
      const add = r('#addfile'), pick = doc.querySelector('#model-btn'), mbtn = r('#mmodel'), mic = r('#mic'), under = r('.under');
      const label = doc.querySelector('#mmodel .mlabel');
      return {
        isPhone: doc.documentElement.hasAttribute('data-phone'),
        pickDisplay: getComputedStyle(pick).display,
        mbtnDisplay: getComputedStyle(doc.querySelector('#mmodel')).display,
        labelText: label.textContent,
        labelClipped: label.scrollWidth > label.clientWidth + 1,
        addMidY: Math.round(add.top + add.height / 2),
        btnMidY: Math.round(mbtn.top + mbtn.height / 2),
        btnRight: Math.round(mbtn.right),
        underRight: Math.round(under.right),
        micLeft: Math.round(mic.left),
      };
    });
    assert.equal(got.isPhone, false, '桌面宽外壳下 327px 中栏应保持桌面模式');
    assert.equal(got.pickDisplay, 'none', '窄宽桌面中栏应隐藏长版 #model-btn');
    assert.equal(got.mbtnDisplay, 'flex', '窄宽桌面中栏应显示精简胶囊 #mmodel');
    assert.ok(got.labelText.includes('Opus'), `精简胶囊应直接显示短模型名：${JSON.stringify(got)}`);
    assert.equal(got.labelClipped, false, `短模型名不应被截断：${JSON.stringify(got)}`);
    assert.ok(Math.abs(got.addMidY - got.btnMidY) <= 4, `+ 附件钮与模型胶囊应在同一水平行：${JSON.stringify(got)}`);
    assert.ok(got.btnRight <= got.underRight + 1, `模型胶囊不超出 .under：${JSON.stringify(got)}`);
    assert.ok(got.btnRight <= got.micLeft, `模型胶囊不压住话筒：${JSON.stringify(got)}`);

    await frame.locator('#mmodel').click();
    await frame.locator('.menu.mpicker:not([hidden]) .mp-foot .mp-btn').first().waitFor();
    const popBox = await page.evaluate(() => {
      const doc = document.getElementById('f').contentDocument;
      const pr = doc.querySelector('.menu.mpicker').getBoundingClientRect();
      return { left: Math.round(pr.left), right: Math.round(pr.right), w: doc.documentElement.clientWidth };
    });
    assert.ok(popBox.left >= 0 && popBox.right <= popBox.w + 1, `模型选择弹窗应在窄栏可视区内：${JSON.stringify(popBox)}`);
  } finally { await page.close(); srv.close(); }
});

test('手机 390×844：模型选择抽屉选项很多时，底部「取消 / 确认」按钮固定在抽屉可视区域内不裁切', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'x', name: 'x' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  try {
    await page.goto(`${srv.base}/term/chat?id=x&phone=1`);
    await page.waitForSelector('#text');
    await page.evaluate(() => {
      const models = [];
      for (const [agent, group] of [['claude', 'Claude'], ['codex', 'Codex'], ['gemini', 'Gemini'], ['goose', 'Goose (本地)']]) {
        for (let i = 1; i <= 8; i++) models.push({ agent, group, model: `${agent}-m${i}`, name: `${group} Model ${i}`, efforts: ['low', 'medium', 'high', 'max'] });
      }
      const d = {
        catbox: 'tune', agent: 'claude', model: 'claude-m1', effort: 'medium', tunes: {}, models,
        image: { agent: 'codex', name: 'Codex', options: [{ agent: 'codex', name: 'Codex' }, { agent: 'gemini', name: 'Gemini' }, { agent: 'local', name: '本地' }] },
      };
      window.dispatchEvent(new MessageEvent('message', { data: d, source: window.parent }));
      window.dispatchEvent(new MessageEvent('message', {
        data: {
          catbox: 'all-usage',
          byAgent: {
            claude: { windows: [{ key: 'five', label: '5 小时', left: 60, resetAt: Date.now() + 3600e3 }, { key: 'week', label: '每周', left: 80, resetAt: Date.now() + 86400e3 }] },
            codex: { windows: [{ key: 'five', label: '5 小时', left: 50, resetAt: Date.now() + 3600e3 }, { key: 'week', label: '每周', left: 70, resetAt: Date.now() + 86400e3 }] },
          },
        },
        source: window.parent,
      }));
    });
    await page.waitForSelector('#mmodel:not([hidden])');
    await page.click('#mmodel');
    await page.waitForSelector('.menu.mpicker:not([hidden]) .mp-foot .mp-btn');
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const got = await page.evaluate(() => {
      const pop = document.querySelector('.menu.mpicker');
      const body = pop.querySelector('.mp-body');
      const foot = pop.querySelector('.mp-foot');
      const btns = [...foot.querySelectorAll('.mp-btn')].map(b => {
        const r = b.getBoundingClientRect();
        return { text: b.textContent, top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) };
      });
      const pr = pop.getBoundingClientRect();
      return {
        popTop: Math.round(pr.top), popBottom: Math.round(pr.bottom), vh: window.innerHeight,
        hasBody: !!body, overflow: getComputedStyle(pop).overflowY, btns,
      };
    });
    assert.equal(got.hasBody, true, `应有中间滚动容器：${JSON.stringify(got)}`);
    assert.equal(got.overflow, 'hidden', `抽屉本身应 overflow: hidden：${JSON.stringify(got)}`);
    assert.equal(got.btns.length, 2, `应有取消和确认两个按钮：${JSON.stringify(got)}`);
    for (const b of got.btns) {
      assert.ok(b.height >= 24, `按钮高度正常：${JSON.stringify(b)}`);
      assert.ok(b.top >= got.popTop && b.bottom <= got.popBottom + 1, `按钮应在抽屉可视区域内：${JSON.stringify(got)}`);
      assert.ok(b.bottom <= got.vh, `按钮不应超出屏幕底边：${JSON.stringify(got)}`);
    }
  } finally { await ctx.close(); srv.close(); }
});

test('换 Agent 的面板：没专门选过生图的，点了别家，生图那排当场跟着变；自己点过的不变', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'x', name: 'x' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=x&lang=zh`);
    await page.waitForSelector('#text');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { source: window.parent, data: { catbox: 'tune', agent: 'claude', model: 'opus', effort: 'medium', tunes: {},
      models: [{ agent: 'claude', model: 'opus', name: 'Opus', group: 'Claude', efforts: ['medium'] }, { agent: 'codex', model: 'gpt', name: 'GPT', group: 'Codex', efforts: ['medium'] }],
      image: { agent: 'gemini', own: false, follow: { claude: 'gemini', codex: 'codex' }, options: [{ agent: 'gemini', name: 'Gemini' }, { agent: 'codex', name: 'Codex' }, { agent: 'local', name: '本地' }] } } })));
    await page.click('#model-btn');
    const drawn = () => page.locator('.mp-img-opts [aria-selected="true"]').innerText();
    assert.equal(await drawn(), 'Gemini');
    const pick = name => page.locator('.mpicker .mp-opt:not(.compact)', { hasText: name }).first().click();
    await pick('Codex');
    assert.equal(await drawn(), 'Codex');
    await page.locator('.mp-img-opts .mp-opt', { hasText: '本地' }).click();
    await pick('Claude');
    assert.equal(await drawn(), '本地');
  } finally { await page.close(); srv.close(); }
});

// 点按钮不给焦点的浏览器（Safari）：用脚本点，焦点不会落到按钮上，跟它一样
const TUNE = { catbox: 'tune', agent: 'claude', model: 'm0', effort: 'high', tunes: {}, models: Array.from({ length: 9 }, (_, i) => ({ agent: 'claude', model: `m${i}`, name: `型号${i}`, group: 'Claude', efforts: ['low', 'high'] })), image: { agent: 'codex', name: 'Codex', options: [{ agent: 'codex', name: 'Codex' }] } };
async function openPicker(opts) {
  const srv = await chatPageServer(chatStubs());
  const ctx = await browser.newContext({ hasTouch: true, isMobile: true, ...opts }), page = await ctx.newPage();
  const close = async () => { await ctx.close(); srv.close(); };
  try {
    await page.goto(`${srv.base}/term/chat?id=x&phone=1&lang=zh`);
    await page.waitForFunction(() => document.getElementById('cover').hidden);
    await page.evaluate(d => window.dispatchEvent(new MessageEvent('message', { source: window.parent, data: d })), TUNE);
    await page.tap('#mmodel');
    await page.waitForSelector('.menu.mpicker:not([hidden]) .mp-foot .mp-btn', { state: 'attached' });
  } catch (e) { await close(); throw e; }
  return { page, close };
}
const noBrowser = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

test('手机选模型：滑到底点最后一个，列表停在原处，选中的那项整个露着', { skip: noBrowser }, async () => {
  const { page, close } = await openPicker({ viewport: { width: 390, height: 844 } });
  try {
    const got = await page.evaluate(() => {
      const list = () => document.querySelectorAll('.mpicker .mp-list')[1];
      list().scrollTop = list().scrollHeight;
      const was = list().scrollTop;
      [...list().querySelectorAll('.mp-opt')].at(-1).click();
      const on = list().querySelector('[aria-selected="true"]'), a = list().getBoundingClientRect(), b = on.getBoundingClientRect();
      return { was, now: list().scrollTop, name: on.querySelector('.mp-name').textContent, shown: b.top >= a.top - 1 && b.bottom <= a.bottom + 1 };
    });
    assert.ok(got.was > 0, `列表要滚得动才测得到：${JSON.stringify(got)}`);
    assert.deepEqual([got.name, got.shown], ['型号8', true], JSON.stringify(got));
    assert.ok(Math.abs(got.now - got.was) <= 1, `不跳：${JSON.stringify(got)}`);
  } finally { await close(); }
});

test('手机横屏选模型：「确认」不用滑就露着，滑到底也不盖住最后一行', { skip: noBrowser }, async () => {
  const { page, close } = await openPicker({ viewport: { width: 756, height: 247 } });
  try {
    const look = () => page.evaluate(() => {
      const pop = document.querySelector('.mpicker'), p = pop.getBoundingClientRect(), b = pop.querySelector('.mp-btn.main').getBoundingClientRect(), body = pop.querySelector('.mp-body').getBoundingClientRect(), foot = pop.querySelector('.mp-foot').getBoundingClientRect();
      return { rolls: pop.scrollHeight > pop.clientHeight, shown: b.top >= p.top && b.bottom <= Math.min(p.bottom, innerHeight), clear: body.bottom <= foot.top + 1 };
    });
    assert.deepEqual(await look().then(({ rolls, shown }) => [rolls, shown]), [true, true]);
    await page.evaluate(() => { const pop = document.querySelector('.mpicker'); pop.scrollTop = pop.scrollHeight; });
    assert.deepEqual(await look(), { rolls: true, shown: true, clear: true });
  } finally { await close(); }
});

test('触屏上能打字、能选的框不小于 16px（iPhone 一点就放大整页），桌面不变', { skip: noBrowser }, async () => {
  const srv = await chatPageServer(), BOXES = [['lib/agent/chat.css', 'input', 'qown', '13px'], ['tabs/settings/settings.css', 'select', 'picksel', '13px'], ['tabs/settings/settings.css', 'input', 'host-in', '12.5px'], ['tabs/dev/dev.css', 'input', 'triage-input', '13px']];
  try {
    for (const [hasTouch, want] of [[true, () => '16px'], [false, x => x[3]]]) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch, isMobile: hasTouch }), page = await ctx.newPage();
      try {
        await page.goto(`${srv.base}/raw/catbox/tabs/dev/dev.css`);
        for (const b of BOXES) {
          const size = await page.evaluate(async ([css, tag, cls]) => {
            const s = new CSSStyleSheet(); s.replaceSync(await (await fetch(`/raw/catbox/${css}`)).text()); document.adoptedStyleSheets = [s];
            const e = document.createElement(tag); e.className = cls; document.body.append(e);
            return getComputedStyle(e).fontSize;
          }, b);
          assert.equal(size, want(b), `${b[2]}（${hasTouch ? '触屏' : '鼠标'}）`);
        }
      } finally { await ctx.close(); }
    }
  } finally { srv.close(); }
});
