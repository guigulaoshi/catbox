// 服务端回给界面的报错（new Error('…') 和 send(..., { error: '…' })）都要有英文：英文界面不冒出一句中文报错
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const mjs = d => readdirSync(path.join(plat, d)).filter(f => f.endsWith('.mjs')).map(f => path.join(d, f));

test('Token 柱状图多行 tooltip 与回收站 aria-label 在 i18n.js 中可正确翻成英文', async () => {
  const vm = await import('node:vm');
  const src = readFileSync(path.join(plat, 'web/i18n.js'), 'utf8');
  const win = {
    location: { search: '?lang=en' },
    localStorage: { getItem: () => null, setItem: () => {} },
    addEventListener: () => {},
    alert: () => {},
    confirm: () => true,
  };
  win.window = win;
  const doc = {
    documentElement: { lang: '' },
    body: null,
    readyState: 'loading',
    addEventListener: () => {},
  };
  vm.runInNewContext(src, { window: win, location: win.location, document: doc, URLSearchParams, MutationObserver: class { observe() {} }, Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 } });
  assert.equal(win.catboxT('2026-12-19\n总计 1.2M · 净消耗 340K\nClaude 1.2M'), '2026-12-19\nTotal 1.2M · Net 340K\nClaude 1.2M');
  assert.equal(win.catboxT('2026-12-19\n总计 500 · 净消耗 100'), '2026-12-19\nTotal 500 · Net 100');
  assert.equal(win.catboxT('把「日志」挪进废纸篓'), 'Move “Logs” to the Trash');
  assert.equal(win.catboxT('出错了：SCHED_ERR_2026'), 'Failed: SCHED_ERR_2026');
  assert.equal(win.catboxT('做完了，结果在对话里'), 'Done; see the chat for the result');
  assert.equal(win.catboxT('跑了太久，收掉了'), 'Ran too long and was stopped');
  assert.equal(win.catboxT('手动停了'), 'Stopped by hand');
  assert.equal(win.catboxT('还没跑过'), 'Hasn’t run yet');
  // 抓来的部分带 $& $' 这类：原样留着，不被当成替换符
  assert.equal(win.catboxT(' 出错了：a$&b$\'c '), ' Failed: a$&b$\'c ');
  // 任务页英文拼写统一为 To-do
  assert.equal(win.catboxT('待办 / 待议'), 'To-do / To discuss');
  assert.equal(win.catboxT('待办 4'), 'To-do 4');
  assert.equal(win.catboxT('待办 (4)'), 'To-do (4)');
  assert.equal(win.catboxT('待办、任务、Token、开发、文档'), 'Todo, Tasks, Token, Dev, Docs');
  assert.equal(win.catboxT('原片、工程、成片'), 'footage, project, final cuts');
  // 归档页下级对话与剩余天数的英文单复数
  assert.equal(win.catboxT('12月26日 09:00 归档 · 本地还留 30 天 · 连同 1 个下级对话'), 'Archived 12/26 09:00 · 30 days left locally · with 1 sub-chat');
  assert.equal(win.catboxT('12月26日 09:00 归档 · 本地还留 1 天 · 连同 2 个下级对话'), 'Archived 12/26 09:00 · 1 day left locally · with 2 sub-chats');
  assert.equal(win.catboxT('12月26日 09:00 归档 · 本地已删除，只在备份里有 · 连同 1 个下级对话'), 'Archived 12/26 09:00 · Deleted locally, only in backup · with 1 sub-chat');
  assert.equal(win.catboxT('12月26日 09:00 归档 · 本地已删除，没备份过，找不回来'), 'Archived 12/26 09:00 · Deleted locally, never backed up, so it’s gone');
  assert.equal(win.catboxT('12月26日 09:00 归档 · 本地已删除，备份里有的话能取回'), 'Archived 12/26 09:00 · Deleted locally, can be restored if it was backed up');
  assert.equal(win.catboxT('备份里只有 12月26日 09:00 的，之后改的找不回来'), 'The backup only has the 12/26 09:00 version; later changes can’t be recovered');
  assert.equal(win.catboxT('12月26日 09:00 归档 · 本地已删除，只在备份里有 · 连同 2 个下级对话'), 'Archived 12/26 09:00 · Deleted locally, only in backup · with 2 sub-chats');
  // 写操作兜底与处理中按钮文案的英文翻译，以及原始错误净化
  assert.equal(win.catboxT('没成功，稍后再试'), 'Didn’t work; try again later');
  assert.equal(win.catboxT('处理中…'), 'Working…');
  assert.equal(win.catboxT('删除中…'), 'Deleting…');
  assert.equal(win.catboxT('恢复中…'), 'Restoring…');
  assert.equal(win.catboxT('暂停中…'), 'Pausing…');
  assert.equal(win.catboxErr(500, 'SQLITE_BUSY: database is locked at /app/core/db.mjs:42'), '没成功，稍后再试');
  assert.equal(win.catboxErr(500, 'Internal Server Error'), '没成功，稍后再试');
  assert.equal(win.catboxErr(400, 'ENOENT: no such file /Users/a/b.json'), '没成功，稍后再试');
  assert.equal(win.catboxErr(403, '这段对话的定时任务文件坏了，先修好再改'), '这段对话的定时任务文件坏了，先修好再改');
  assert.equal(win.catboxErr(500, '文件没存上，看看磁盘是不是满了'), '文件没存上，看看磁盘是不是满了');
});

test('英文词典里一个中文只有一条（重复的后一条悄悄盖掉前一条，前面那处的意思就译错了）', async () => {
  const src = readFileSync(path.join(plat, 'web/i18n.js'), 'utf8');
  const body = src.slice(src.indexOf('const WORDS = {'), src.indexOf('const WEEK ='));
  const seen = new Set(), dup = [];
  for (const m of body.matchAll(/'((?:[^'\\]|\\.)*)'\s*:\s*['"`]/g)) {
    if (!/[㐀-鿿]/.test(m[1])) continue;
    if (seen.has(m[1])) dup.push(m[1]); else seen.add(m[1]);
  }
  assert.ok(seen.size > 100, '读到了词典');
  assert.deepEqual(dup, []);
});

test('一行里带条件的报错、发给界面的结论也都有英文', () => {
  const words = readFileSync(path.join(plat, 'web/i18n.js'), 'utf8'), missing = [];
  for (const f of [...mjs('core'), ...mjs('lib/agent'), ...mjs('lib/term'), 'server.mjs', 'lib/server.mjs']) {
    if (f.endsWith('phone-notify.mjs')) continue;   // 自带中英两套
    for (const line of readFileSync(path.join(plat, f), 'utf8').split('\n')) {
      if (!/new Error\(|\berror: |errs\.push\(|userMessage|summary: /.test(line) || line.trim().startsWith('//')) continue;
      for (const [, s] of line.matchAll(/'([^'`$]*[一-鿿]{2}[^'`$]*)'/g)) if (!words.includes(`'${s}'`) && !words.includes(`"${s}"`)) missing.push(`${f}：${s}`);
    }
  }
  assert.deepEqual(missing, [], '这几句在 web/i18n.js 里没有英文');
});

test('i18n.js 持久化 catbox.lang，被踢回配对页（/?probe=1）时按用户选过的语言而非系统语言渲染', async () => {
  const vm = await import('node:vm');
  const i18nSrc = readFileSync(path.join(plat, 'web/i18n.js'), 'utf8');
  const pairSrc = readFileSync(path.join(plat, 'web/pair.js'), 'utf8');
  const runFlow = ({ catboxLang, navLang }) => {
    const store = new Map();
    const localStorage = {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
    };
    const win = {
      CATBOX_LANG: catboxLang,
      location: { search: '', href: 'https://example.test/' },
      localStorage,
      addEventListener: () => {},
      alert: () => {},
      confirm: () => true,
    };
    win.window = win;
    const doc = { documentElement: { lang: '' }, body: null, readyState: 'loading', addEventListener: () => {} };
    vm.runInNewContext(i18nSrc, { window: win, location: win.location, localStorage, document: doc, URLSearchParams, MutationObserver: class { observe() {} }, Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 } });
    assert.equal(store.get('catbox.lang'), catboxLang);

    // 模拟设备被移除后踢回 /?probe=1，系统浏览器语言为 navLang
    const h1 = { dataset: { t: '连接猫窝' }, textContent: '连接猫窝' };
    const btn = { dataset: { t: '连接' }, textContent: '连接', disabled: true };
    const mkEl = () => ({ hidden: false, value: '', type: 'password', disabled: false, textContent: '', setAttribute() {}, addEventListener() {}, focus() {} });
    const elems = { pin: mkEl(), pw: mkEl(), 'pw-wrap': mkEl(), tabs: mkEl(), 'tab-pw': mkEl(), 'tab-pin': mkEl(), eye: mkEl(), go: btn, err: mkEl(), f: mkEl(), wait: mkEl() };
    const pairDoc = {
      documentElement: { lang: 'zh-CN' },
      title: '猫窝',
      querySelectorAll: sel => (sel === '[data-t]' ? [h1, btn] : []),
      getElementById: id => elems[id] || mkEl(),
    };
    const pairWin = {
      location: { search: '?probe=1', href: 'https://example.test/?probe=1', replace() {} },
      localStorage,
      sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      navigator: { language: navLang },
      document: pairDoc,
      URLSearchParams,
      AbortController,
      fetch: () => new Promise(() => {}),
      setTimeout: () => 0,
      clearTimeout() {},
      setInterval: () => 0,
      clearInterval() {},
    };
    pairWin.window = pairWin;
    vm.runInNewContext(pairSrc, pairWin);
    return { lang: pairDoc.documentElement.lang, title: pairDoc.title, heading: h1.textContent, button: btn.textContent };
  };

  // 英文系统浏览器里在 CatBox 选了中文 → 踢回 /?probe=1 仍保持中文
  assert.deepEqual(runFlow({ catboxLang: 'zh', navLang: 'en-US' }), { lang: 'zh-CN', title: '猫窝', heading: '连接猫窝', button: '连接' });
  // 中文系统浏览器里在 CatBox 选了英文 → 踢回 /?probe=1 仍保持英文
  assert.deepEqual(runFlow({ catboxLang: 'en', navLang: 'zh-CN' }), { lang: 'en', title: 'CatBox', heading: 'Connect to CatBox', button: 'Connect' });
});

test('对话流系统 note（重启打断、续接、低版本 CLI、切换与报错等）在英文模式下可正确翻译且不残留中文', async () => {
  const vm = await import('node:vm');
  const src = readFileSync(path.join(plat, 'web/i18n.js'), 'utf8');
  const win = {
    location: { search: '?lang=en' },
    localStorage: { getItem: () => null, setItem: () => {} },
    addEventListener: () => {},
    alert: () => {},
    confirm: () => true,
  };
  win.window = win;
  const doc = { documentElement: { lang: '' }, body: null, readyState: 'loading', addEventListener: () => {} };
  vm.runInNewContext(src, { window: win, location: win.location, document: doc, URLSearchParams, MutationObserver: class { observe() {} }, Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 } });

  const cases = [
    ['归档时停下了，这一轮没做完', 'Archived mid-reply; this turn wasn’t finished'],
    ['对话服务停了，这一轮被打断', 'Chat service stopped; this turn was interrupted'],
    ['上次退出时这一轮被打断了，接着做', 'The previous turn was interrupted on exit; continuing'],
    ['Claude 命令行是 1.0.0，比 CatBox 测过的 2.1.337 旧，出问题先升级', 'Claude CLI is 1.0.0, older than 2.1.337 tested with CatBox — upgrade first if issues occur'],
    ['正在干活，本轮结束后换成 Codex · 高', 'Working now; will switch to Codex · high after this turn'],
    ['后台还有任务在跑，等任务结束后换成 Claude Sonnet', 'Background tasks are still running; will switch to Claude Sonnet when they finish'],
    ['正在干活，本轮结束后再换过去', 'Working now; will switch after this turn'],
    ['后台还有任务在跑，等它跑完再换过去', 'Background tasks are still running; will switch when they finish'],
    ['将在就绪后换成 Claude Sonnet · 高', 'Will switch to Claude Sonnet · high once ready'],
    ['将在本轮结束后换成 Codex', 'Will switch to Codex after this turn'],
    ['正在干活，本轮结束后换成 Claude Sonnet，强度低', 'Working now; will switch to Claude Sonnet, effort low after this turn'],
    ['换成 Claude Sonnet · 高', 'Switched to Claude Sonnet · high'],
    ['换成 Antigravity 默认，强度高', 'Switched to Antigravity default, effort high'],
    ['它的 3 个下级对话一起归档。', 'Its 3 sub-chats will be archived too.'],
    ['已停下，刚才的话没有发给 Agent', 'Stopped; your last message wasn’t sent to the agent'],
    ['停不下来，收掉了；再说话接着原来那段', 'Couldn’t stop it, so it was closed; send a message to pick up where you left off'],
    ['重开了；这几句没送出去：hello / world', 'Restarted; these messages weren’t sent: hello / world'],
    ['出错了，正在重试…', 'Something went wrong, retrying…'],
    ['原来那段对话接不上，新开了一段', 'Couldn’t resume the previous chat; started a new one'],
    ['原来那段对话找不到了，新开了一段', 'Couldn’t find the previous chat; started a new one'],
    ['原来那段对话已失效，已自动新开一段继续', 'The previous chat expired; started a new one to continue'],
    ['已停下', 'Stopped'],
    ['额度用完了', 'Usage limit reached'],
    ['额度用完了，今天 15:05 恢复', 'Usage limit reached; resets today 15:05'],
    ['额度用完了（恢复：in 10 min）', 'Usage limit reached (resets: in 10 min)'],
    ['Claude 登录过期了，需要重新登录', 'Claude sign-in expired; please sign in again'],
    ['登录过期了，需要重新登录', 'Sign-in expired; please sign in again'],
    ['Claude 还没登录，需要先登录', 'Claude isn’t signed in yet; please sign in first'],
    ['还没登录，需要先登录', 'Not signed in yet; please sign in first'],
    ['Antigravity 还没登录，需要在终端运行 agy 登录', 'Antigravity isn’t signed in yet; run agy in a terminal to sign in'],
    ['这个模型用不了，换一个', 'This model isn’t available; pick another one'],
    ['原来那段对话找不到了，请重试或重开对话', 'Couldn’t find the previous chat; try again or restart'],
    ['服务太忙，稍后再试', 'Service is busy; try again later'],
    ['网络断了', 'Network disconnected'],
    ['前面的对话已经压缩', 'Earlier conversation was compacted'],
    ['已打断', 'Interrupted'],
    ['已取消', 'Cancelled'],
    ['退出码 未知', 'Unknown exit code'],
  ];
  for (const [zh, en] of cases) {
    const got = win.catboxT(zh);
    assert.equal(got, en, zh);
    assert.doesNotMatch(got, /[㐀-鿿]/, `翻译后不应残留中文：${zh} -> ${got}`);
  }

});

test('对话页英文界面：提示翻成英文显示，登录过期的照样给登录钮', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'note', text: '重开了；这几句没送出去：hello / world', at: 1 }, { k: 'note', text: 'Claude 登录过期了，需要重新登录', at: 2 }], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage();
  try {
    await page.goto(`${srv.base}/term/chat?id=demo&lang=en`);
    await page.waitForSelector('.row.note .loginbtn');
    // 带冒号的提示会被插换行点拆开，要拆之前整句翻好
    const shown = (await page.locator('.row.note').allInnerTexts()).join('\n');
    assert.match(shown, /these messages weren’t sent:/);
    assert.match(shown, /Claude sign-in expired/);
    assert.doesNotMatch(shown, /[㐀-鿿]/);
  } finally { await page.close(); srv.close(); }
});
