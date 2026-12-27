// 桌面外壳多主机（app/hosts.mjs + 设置 › 连接 › 电脑）：配对输入解析、自签证书指纹固定、主机增删切与持久化、设置页交互与中英文巡检
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { certFingerprint, createHostStore, LOCAL_ID, parsePairInput } from '../app/hosts.mjs';
import { selfTls } from '../lib/tls.mjs';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const SKIP = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

test('桌面多主机（app/hosts.mjs）：解析配对链接与 6 位码、自签证书指纹固定、主机持久化与安全边界', async () => {
  // 1. 解析配对输入
  const link = parsePairInput('https://studio.ts.net:4502/p/0123456789abcdef01');
  assert.equal(link.origin, 'https://studio.ts.net:4502');
  assert.equal(link.pairPath, '/p/0123456789abcdef01');
  assert.equal(link.code, '0123456789abcdef01');
  assert.equal(link.digits, '');

  const pinOnly = parsePairInput('living.ts.net', ' 123 456 ');
  assert.equal(pinOnly.origin, 'https://living.ts.net:4502');
  assert.equal(pinOnly.pairPath, '');
  assert.equal(pinOnly.digits, '123456');

  assert.match(parsePairInput('').error, /请输入/);
  assert.match(parsePairInput('javascript:alert(1)').error, /只支持|格式/);
  assert.match(parsePairInput('http://remote.example.com:4502').error, /https/);
  assert.match(parsePairInput('https://living.ts.net:4502', '1234').error, /6 位/);

  // 2. 主机清单持久化与自签证书指纹 TOFU
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-dhosts-'));
  const file = path.join(top, 'hosts.json');
  try {
    const tls = await selfTls(path.join(top, 'tls'), 'catbox');
    const fp = certFingerprint(tls.cert);
    assert.match(fp, /^[0-9a-f]{64}$/);

    const store = createHostStore({ file, localOrigin: 'http://127.0.0.1:4500', localName: '本机Mac' });
    assert.equal(store.isRemote(), false);
    assert.equal(store.list().list.length, 1);
    assert.equal(store.remove(LOCAL_ID).removed, false, '本机不可移除');

    const added = store.add({ origin: 'https://studio.ts.net:4502/', name: '工作室' });
    assert.equal(added.origin, 'https://studio.ts.net:4502');
    assert.equal(store.isRemote(), true);
    assert.equal(store.active().id, added.id);

    // 同地址重复添加不产生重复项
    const dup = store.add({ origin: 'https://studio.ts.net:4502' });
    assert.equal(dup.id, added.id);
    assert.equal(store.list().list.length, 2);

    assert.equal(store.trusts('https://studio.ts.net:4502', fp), false);
    assert.equal(store.setPin('https://studio.ts.net:4502', fp), true);
    assert.equal(store.trusts('https://studio.ts.net:4502', fp), true);
    assert.equal(store.trusts('https://studio.ts.net:4502', '0'.repeat(64)), false);

    assert.equal(store.rename(added.id, '剪辑主机'), true);

    // 重新从磁盘加载，保持上次选中的远端主机与证书指纹
    const store2 = createHostStore({ file, localOrigin: 'http://127.0.0.1:4500', localName: '本机Mac' });
    assert.equal(store2.isRemote(), true);
    assert.equal(store2.active().name, '剪辑主机');
    assert.equal(store2.trusts('https://studio.ts.net:4502', fp), true);

    // 移除当前远端主机后自动退回本机
    const rmRes = store2.remove(added.id);
    assert.equal(rmRes.removed, true);
    assert.equal(rmRes.next.id, LOCAL_ID);
    assert.equal(store2.isRemote(), false);

    // 确认 main.mjs 远端安全隔离契约（选目录、插件、启动与退出不碰远端）
    const mainJs = await readFile(path.join(plat, 'app/main.mjs'), 'utf8');
    assert.match(mainJs, /if \(isRemoteMode\(\) \|\| !local\(e\.senderFrame\?\.url \|\| ''\)\) return ''/, '连远端时禁止选本地目录');
    assert.match(mainJs, /if \(!isRemoteMode\(\)\) startServices\(\)/, '上次停在远端时打开不起本机服务');
    assert.match(mainJs, /const localRunning = await up\(\)/, '退出时仅在本地服务在跑才询问与停止');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('设置 › 连接 › 电脑：普通浏览器隐藏，桌面外壳内展示切换、添加与二次确认移除，英文无残留中文', { skip: SKIP }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-dhosts-ui-'));
  const home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    // 1. 普通浏览器（没有 window.catbox.hosts）：不显示「电脑」块
    const plain = await browser.newPage({ viewport: { width: 820, height: 800 } });
    try {
      await plain.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=zh#conn`);
      await plain.waitForSelector('#pane-conn:not([hidden])', { timeout: 5000 });
      assert.equal(await plain.isVisible('#sec-hosts'), false, '非桌面外壳不显示电脑管理块');
    } finally { await plain.close(); }

    // 2. 桌面外壳（注入模拟 window.catbox.hosts）：可添加、切换、二次确认移除，英文无残留中文
    const page = await browser.newPage({ viewport: { width: 820, height: 800 } });
    try {
      await page.addInitScript(() => {
        window.__hostCalls = [];
        const state = {
          current: 'local',
          list: [
            { id: 'local', name: 'WorkBook', origin: 'http://127.0.0.1:4500', local: true },
            { id: 'h_11112222', name: 'StudioMac', origin: 'https://studio.ts.net:4502', local: false },
          ],
        };
        window.catbox = {
          hosts: {
            list: async () => JSON.parse(JSON.stringify(state)),
            use: async id => { window.__hostCalls.push({ op: 'use', id }); state.current = id; return { ok: true }; },
            add: async payload => {
              window.__hostCalls.push({ op: 'add', payload });
              if (!/^https:\/\//.test(payload.url)) return { error: '远端地址必须使用 https://' };
              const rec = { id: 'h_99998888', name: 'home.ts.net', origin: 'https://home.ts.net:4502', local: false };
              state.list.push(rec);
              state.current = rec.id;
              return { ok: true, host: rec };
            },
            remove: async id => {
              window.__hostCalls.push({ op: 'remove', id });
              state.list = state.list.filter(x => x.id !== id);
              if (state.current === id) state.current = 'local';
              return { ok: true, ...state };
            },
            rename: () => {},
            retry: async () => ({ ok: true }),
          },
        };
      });

      await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=zh#conn`);
      await page.waitForSelector('#sec-hosts:not([hidden]) #hosts .int-row', { timeout: 5000 });
      assert.equal(await page.locator('#hosts .int-row').count(), 2);
      assert.match(await page.locator('#hosts .int-row[data-host-id="local"]').textContent(), /WorkBook.*本机.*当前/);

      // 切换远端
      await page.click('#hosts .int-row[data-host-id="h_11112222"] button[data-act="use"]');
      // 添加远端：先试无效地址报错，再提交有效配对链接
      await page.click('button[data-act="toggle-host-form"]');
      await page.fill('.host-form input[name="url"]', 'http://bad.example:4502');
      await page.click('.host-form button[type="submit"]');
      await page.waitForSelector('.host-form .int-err:not([hidden])', { timeout: 3000 });
      assert.match(await page.textContent('.host-form .int-err'), /https/);

      await page.fill('.host-form input[name="url"]', 'https://home.ts.net:4502/p/0123456789abcdef01');
      await page.click('.host-form button[type="submit"]');
      await page.waitForSelector('#hosts .int-row[data-host-id="h_99998888"]', { timeout: 3000 });

      // 移除需二次确认
      const rmBtn = page.locator('#hosts .int-row[data-host-id="h_11112222"] button[data-act="remove"]');
      await rmBtn.click();
      assert.equal(await rmBtn.textContent(), '确认移除');
      await rmBtn.click();
      await page.waitForFunction(() => !document.querySelector('#hosts .int-row[data-host-id="h_11112222"]'), null, { timeout: 3000 });

      const calls = await page.evaluate(() => window.__hostCalls);
      assert.deepEqual(calls.map(c => c.op), ['use', 'add', 'add', 'remove']);

      // 英文界面：无残留中文、按钮不折行
      await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=en#conn`);
      await page.waitForSelector('#sec-hosts:not([hidden]) #hosts .int-row', { timeout: 5000 });
      await page.click('button[data-act="toggle-host-form"]');
      await page.waitForSelector('.host-form', { timeout: 3000 });
      const secText = await page.textContent('#sec-hosts');
      assert.match(secText, /Computers/);
      assert.match(secText, /This computer/);
      assert.match(secText, /Connect/);
      assert.deepEqual(secText.match(/[\u4e00-\u9fff]+/g) || [], [], `英文电脑管理块残留中文：${secText}`);
      assert.equal(await page.$eval('#host-acts button', b => getComputedStyle(b).whiteSpace), 'nowrap');

      // 断线页 remote-fail.html：长 Tailscale 域名、无空格长错误码在 320px 窄屏也不横向溢出
      const failPage = await browser.newPage({ viewport: { width: 320, height: 568 } });
      try {
        await failPage.addInitScript(() => {
          window.catbox = {
            hosts: {
              list: async () => ({
                current: 'h1',
                list: [
                  { id: 'local', name: 'WorkBook', local: true },
                  { id: 'h1', name: 'Office', origin: 'https://office.ts.net:4502', current: true },
                  { id: 'h2', name: 'StudioMacBookProMaxUltraLongName', origin: 'https://studio-macbook-pro-m4-max.tail12345.ts.net:4502' },
                ],
              }),
              use: async () => {},
            },
          };
        });
        const failUrl = new URL('../app/remote-fail.html', import.meta.url);
        failUrl.search = '?lang=en&name=VeryLongNoSpaceHostNameForNarrowScreenCheck&url=https://office.ts.net:4502&why=away';
        await failPage.goto(failUrl.href);
        await failPage.waitForSelector('.hrow', { timeout: 3000 });
        const ov = await failPage.evaluate(() => ({
          doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          main: document.querySelector('main').scrollWidth - document.querySelector('main').clientWidth,
        }));
        assert.ok(ov.doc <= 0 && ov.main <= 0, `remote-fail.html 320px 不应横向溢出：${JSON.stringify(ov)}`);
      } finally { await failPage.close(); }
    } finally { await page.close(); }
  } finally {
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('桌面外壳边界：hosts.add 规范化大写 origin，main.mjs 对已保存证书指纹变更弹窗告警，quitLines 容错空项', async () => {
  const { createHostStore } = await import('../app/hosts.mjs');
  const { quitLines } = await import('../app/quit.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-dhosts-edge-'));
  try {
    const store = createHostStore({ file: path.join(top, 'hosts.json'), localOrigin: 'http://127.0.0.1:4500', localName: 'Local' });
    const a = store.add({ origin: 'HTTPS://PEER.TS.NET:4502/', name: 'PeerA' });
    const b = store.add({ origin: 'https://peer.ts.net:4502', name: 'PeerB', pin: 'a'.repeat(64) });
    assert.equal(a.id, b.id, '大小写不同的同一 origin 必须合并');
    assert.equal(b.origin, 'https://peer.ts.net:4502');
    assert.equal(store.byOrigin('HTTPS://PEER.TS.NET:4502/')?.pin, 'a'.repeat(64), 'byOrigin 规范化后可查到已保存指纹');
    const mainJs = await readFile(new URL('../app/main.mjs', import.meta.url), 'utf8');
    assert.match(mainJs, /hostStore\.byOrigin\(origin\)\?\.pin/, 'certificate-error 必须通过 hostStore.byOrigin 读已保存指纹');
    assert.match(mainJs, /const changed = !!\(savedPin && savedPin !== fp\)/, '已保存指纹变更时必须识别为 changed');
    assert.match(mainJs, /type: changed \? 'warning' : 'question'/, '指纹变更弹窗用 warning');
    assert.match(mainJs, /defaultId: changed \? 1 : 0/, '指纹变更弹窗默认选取消');
    const lines = quitLines({ work: [null, { id: 'w1' }], chats: [undefined, { id: 'w1', name: 'dup' }, { id: 'c1', name: 'A' }, { name: 'B' }] });
    assert.deepEqual(lines, ['「w1」正在进行中（直播、导出……）', '「A」的 Agent 正在干活', '「B」的 Agent 正在干活']);
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('断线页 remote-fail.html：浅色 --mute 达标 AA、中文主机名与地址标 translate="no"、按钮即时防重入与失败恢复', { skip: SKIP }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 560, height: 640 }, colorScheme: 'light' });
  try {
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      window.__calls = [];
      window.__pending = [];
      const defer = (op, arg) => new Promise((resolve, reject) => {
        window.__calls.push(arg === undefined ? { op } : { op, arg });
        window.__pending.push({ resolve, reject });
      });
      window.catbox = {
        hosts: {
          list: async () => ({
            current: 'h1',
            list: [
              { id: 'local', name: '本机', local: true },
              { id: 'h1', name: '工作室', origin: 'https://studio.ts.net:4502', current: true },
              { id: 'h2', name: '客厅主机', origin: 'https://living.ts.net:4502' },
            ],
          }),
          retry: () => defer('retry'),
          use: id => defer('use', id),
        },
      };
    });

    const failUrl = new URL('../app/remote-fail.html', import.meta.url);
    failUrl.search = '?lang=en&name=%E5%B7%A5%E4%BD%9C%E5%AE%A4&url=https://studio.ts.net:4502&why=refused';
    await page.goto(failUrl.href);
    await page.waitForSelector('.hrow', { timeout: 3000 });

    assert.equal(await page.locator('#why').textContent(), "That computer is on, but CatBox isn't running on it.");
    // 1. 浅色模式 --mute 对比度达标 WCAG AA（#5f6370）
    const muteVal = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--mute').trim());
    assert.equal(muteVal, '#5f6370');

    // 2. 中文主机名与 URL 均标 translate="no"，且英文模式下 translate="no" 外无残留中文
    const i18nCheck = await page.evaluate(() => {
      const titleSpan = document.querySelector('#title span[translate="no"]');
      const urlAttr = document.querySelector('#url')?.getAttribute('translate');
      const rowNameAttr = document.querySelector('.hrow b')?.getAttribute('translate');
      const rowOriginAttr = document.querySelector('.hrow span')?.getAttribute('translate');
      const leaked = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        if (/[\u3400-\u9fff]/.test(n.nodeValue) && !n.parentElement?.closest('[translate="no"], script, style')) {
          leaked.push(n.nodeValue.trim());
        }
      }
      return { titleHost: titleSpan?.textContent, urlAttr, rowNameAttr, rowOriginAttr, leaked };
    });
    assert.deepEqual(i18nCheck, {
      titleHost: '工作室',
      urlAttr: 'no',
      rowNameAttr: 'no',
      rowOriginAttr: 'no',
      leaked: [],
    });

    // 3. 点击 #retry、#local、.hrow button：立刻禁用全部按钮、切「正在…」文案、防重入，Promise 失败或返回后恢复
    const checkBtn = async (selector, origText, busyText, settleMode, expectCall) => {
      await page.click(selector);
      const during = await page.evaluate(sel => ({
        text: document.querySelector(sel).textContent,
        allDisabled: [...document.querySelectorAll('button.btn')].every(b => b.disabled),
        calls: window.__calls.length,
      }), selector);
      assert.equal(during.text, busyText);
      assert.equal(during.allDisabled, true);
      // 禁用期间再尝试触发点击不应重入
      await page.evaluate(sel => document.querySelector(sel).click(), selector);
      assert.equal(await page.evaluate(() => window.__calls.length), during.calls);

      await page.evaluate(mode => {
        const p = window.__pending.shift();
        if (mode === 'reject') p.reject(new Error('boom'));
        else p.resolve({ ok: true });
      }, settleMode);

      await page.waitForFunction(sel => !document.querySelector(sel).disabled, selector, { timeout: 3000 });
      const after = await page.evaluate(sel => ({
        text: document.querySelector(sel).textContent,
        anyDisabled: [...document.querySelectorAll('button.btn')].some(b => b.disabled),
        last: window.__calls[window.__calls.length - 1],
      }), selector);
      assert.equal(after.text, origText);
      assert.equal(after.anyDisabled, false);
      assert.deepEqual(after.last, expectCall);
    };

    await checkBtn('#retry', 'Retry', 'Retrying…', 'reject', { op: 'retry' });
    await checkBtn('#local', 'Switch to this computer', 'Switching…', 'resolve', { op: 'use', arg: 'local' });
    await checkBtn('.hrow button', 'Switch', 'Switching…', 'reject', { op: 'use', arg: 'h2' });

    // 中文模式下反馈文案正确
    failUrl.search = '?lang=zh&name=%E5%B7%A5%E4%BD%9C%E5%AE%A4&url=https://studio.ts.net:4502';
    await page.goto(failUrl.href);
    await page.waitForSelector('.hrow', { timeout: 3000 });
    await checkBtn('#retry', '重试', '正在重试…', 'resolve', { op: 'retry' });
    await checkBtn('#local', '切回本机', '正在切回…', 'reject', { op: 'use', arg: 'local' });
    await checkBtn('.hrow button', '切换', '正在切换…', 'resolve', { op: 'use', arg: 'h2' });
  } finally {
    await ctx.close();
  }
});

test('断线页 remote-fail.html：没有别的电脑可切时不露空的分隔区', { skip: SKIP }, async () => {
  const ctx = await browser.newContext();
  try {
    const page = await ctx.newPage();
    await page.goto(new URL('../app/remote-fail.html', import.meta.url).href);
    assert.equal(await page.locator('#others').isVisible(), false);
  } finally { await ctx.close(); }
});
