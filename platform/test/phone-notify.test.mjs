// 手机通知：电脑算好「在忙什么」和「有什么要看」（GET /api/notify），安卓 App 照着画；三种模式在「设置 › 通用」里选（只在安卓 App 里有）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { aliasOf, createPhoneNotify, digest, STEP_MS } from '../core/phone-notify.mjs';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';
import { methodOf } from './_java.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = p => readFile(path.join(plat, p), 'utf8');
const browser = await openBrowser();
test.after(() => browser?.close());
const memo = () => ({ text: new Map() });
const chat = (id, x = {}) => ({ id, name: `对话${id}`, phase: '', doneAt: 0, seenAt: 0, bg: false, ...x });
const running = step => ({ phase: 'run', items: [{ k: 'me', text: '做' }, { k: 'tools', list: [step] }] });

test('平台写的留痕：标题说有事要看，正文直接用那一行，不去读整段对话', async () => {
  const d = await digest({ list: [chat('a', { phase: 'done', doneAt: 5, notice: '⚠️【定时任务「读数」】有 2 条要看' })], snapshot: async () => assert.fail('不用读'), memo: memo() });
  assert.deepEqual(d.attention, [{ key: 'a:notice:5', id: 'a', title: '对话a：有事要看', text: '⚠️【定时任务「读数」】有 2 条要看' }]);
});

test('常驻那条：空闲、一段在忙写到哪一步、几段在忙各一行；英文界面给英文', async () => {
  const snap = { a: running('读文件'), b: { phase: 'run', items: [{ k: 'me', text: '做' }] } };
  const go = (list, lang) => digest({ list, snapshot: async id => snap[id], lang, memo: memo() });
  assert.deepEqual((await go([chat('a')])).status, { title: '猫窝', text: '空闲', lines: [] });
  assert.deepEqual((await go([chat('a', { phase: 'run' })])).status, { title: '对话a', text: '读文件', lines: ['对话a：读文件'] });
  const many = await go([chat('a', { phase: 'run' }), chat('b', { phase: 'run' }), chat('c', { bg: true })]);
  assert.equal(many.busy, 3);
  assert.deepEqual(many.status, { title: '3 段对话在忙', text: '对话a：读文件；对话b：思考中；对话c：后台在跑', lines: ['对话a：读文件', '对话b：思考中', '对话c：后台在跑'] });
  assert.deepEqual((await go([chat('b', { phase: 'run', name: 'B' }), chat('c', { bg: true, name: 'C' })], 'en')).status, { title: '2 chats working', text: 'B: Thinking; C: Running in background', lines: ['B: Thinking', 'C: Running in background'] });
  assert.equal((await go([chat('a')], 'en')).status.text, 'Idle');
});

test('有事：等回答、干完没看、出错；看过了、又开始干活就收掉；后台还在跑不算干完', async () => {
  const m = memo();
  let reads = 0;
  const snap = { a: { items: [{ k: 'ask', id: 'q1', done: false, questions: [{ q: '选哪个？' }] }] }, b: { items: [{ k: 'ai', text: '**做好了**，见 [说明](/x)\n\n| 平台 | 状态 |\n|---|---|\n| 甲 | 好 |' }] }, c: { items: [{ k: 'note', text: '额度用完了' }] } };
  const go = list => digest({ list, snapshot: async id => { reads++; return snap[id]; }, memo: m });
  const all = [chat('a', { phase: 'ask' }), chat('b', { phase: 'done', doneAt: 100, seenAt: 50 }), chat('c', { phase: 'error', doneAt: 90 })];
  const d = await go(all);
  assert.deepEqual(d.attention, [
    { key: 'a:ask:q1', id: 'a', title: '对话a：等你回答', text: '选哪个？' },
    { key: 'b:done:100', id: 'b', title: '对话b：干完了', text: '做好了，见 说明' },
    { key: 'c:error:90', id: 'c', title: '对话c：出错停下了', text: '额度用完了' },
  ]);
  assert.equal(d.status.text, '空闲 · 3 段等你看');
  await go(all);
  snap.a.items = [{ k: 'ask', id: 'q1', done: true }, { k: 'ask', id: 'q2', done: false, questions: [{ q: '再选一个？' }] }];
  assert.deepEqual((await go([all[0]])).attention.map(a => [a.key, a.text]), [['a:ask:q2', '再选一个？']], '答完又问了一个（中间没看到）：算新的一件事');
  await go(all); reads = 0; await go(all); await go(all);
  assert.equal(reads, 2, '干完的正文只读一次，等回答的每次看是哪一问');
  assert.deepEqual((await go([chat('b', { phase: 'done', doneAt: 100, seenAt: 100 })])).attention, [], '看过了就没了');
  assert.deepEqual((await go([chat('b', { phase: 'done', doneAt: 200, seenAt: 100, bg: true })])).attention, [], '后台还在跑，不算干完');
});

test('挂着等：换了在忙的对话、有新的要看马上回；只是步骤往前走攒一攒；没变化等满才回', async () => {
  let clock = 0, list = [chat('a', { phase: 'run' })], step = '一', onPause = () => {};
  const n = createPhoneNotify({ list: async () => list, snapshot: async () => running(step), now: () => clock, pause: async ms => { clock += ms; onPause(); } });
  const ask = async q => { let got; const from = clock; await n.handle({ req: { method: 'GET' }, url: new URL(`http://x/api/notify?${q}`), send: (_, d) => { got = d; } }); return { ...got, took: clock - from }; };
  const first = await ask('');
  assert.equal(first.took, 0, '头一次马上回');
  assert.equal((await ask(`sig=${first.sig}&wait=50`)).took, 50000, '没变化等满');
  onPause = () => { step = '二'; };
  const moved = await ask(`sig=${first.sig}&wait=50`);
  assert.equal(moved.status.text, '二');
  assert.ok(moved.took >= STEP_MS && moved.took < STEP_MS + 5000, `步骤变了攒到 ${STEP_MS}：${moved.took}`);
  onPause = () => { list = [chat('a', { phase: 'ask' })]; };
  const asked = await ask(`sig=${moved.sig}&wait=50`);
  assert.equal(asked.attention[0].key, 'a:ask:');
  assert.ok(asked.took <= 5000, `有事马上回：${asked.took}`);
});

test('刚看过，手机紧接着来问：不拿存着的、也不拿正在算的旧结果', async () => {
  let seenAt = 0, hold = null;
  const n = createPhoneNotify({ list: async () => { const at = seenAt; await hold; return [chat('a', { phase: 'done', doneAt: 5, seenAt: at })]; }, snapshot: async () => ({ items: [] }), now: () => 1000 });
  const count = async () => (await n.get()).attention.length;
  assert.equal(await count(), 1);
  seenAt = 5;
  assert.equal(await count(), 1, '一秒内用存着的');
  n.stale();
  assert.equal(await count(), 0);
  seenAt = 0; n.stale();
  const go = Promise.withResolvers(); hold = go.promise;
  const old = n.get();
  seenAt = 5; n.stale();
  const next = n.get();
  go.resolve(); hold = null;
  assert.deepEqual([(await old).attention.length, (await next).attention.length, await count()], [1, 0, 0]);
});

test('安卓 App：服务和权限声明齐；改设置的入口要钥匙；划掉 App 只停常驻的、系统定时那次照旧；在屏幕上不弹；头一次只记不弹', async () => {
  const manifest = await read('android/AndroidManifest.xml');
  for (const p of ['POST_NOTIFICATIONS', 'FOREGROUND_SERVICE_SPECIAL_USE', 'ACCESS_NETWORK_STATE', 'RECEIVE_BOOT_COMPLETED']) assert.match(manifest, new RegExp(`android.permission.${p}"`), `缺 ${p}`);
  assert.match(manifest, /android:name="\.Notify" android:exported="false" android:foregroundServiceType="specialUse"/);
  assert.match(manifest, /android:name="\.Notify\$Check" android:exported="false" android:permission="android\.permission\.BIND_JOB_SERVICE"/);
  const main = await read('android/src/local/catbox/workbench/MainActivity.java'), svc = await read('android/src/local/catbox/workbench/Notify.java');
  assert.match(main, /if \(!keyOk\(k\)\) return errRes\("unauthorized"\);[\s\S]*?case "notify\.setMode":[\s\S]*?case "notify\.allow":/, '通用桥的 notify.setMode / notify.allow 先验钥匙');
  assert.match(main, /@JavascriptInterface public String capabilities\(\)/, '安卓通用桥暴露 capabilities');
  assert.match(main, /@JavascriptInterface public String callSync\(/, '安卓通用桥暴露 callSync');
  assert.match(main, /@JavascriptInterface public void call\(/, '安卓通用桥暴露异步 call');
  assert.match(methodOf(svc, /void onTaskRemoved\(/), /stopSelf\(\)/);
  assert.match(methodOf(svc, /void onDestroy\(\)/), /\S/);
  assert.doesNotMatch(methodOf(svc, /void onDestroy\(\)/), /JobScheduler|cancel\(JOB\)|clearEvents/, '常驻服务停了不动系统定时任务');
  assert.match(svc, /if \(on\) schedule\(c, \w+\);/, '常驻模式也排着系统定时任务');
  assert.match(manifest, /<activity-alias android:name="\.Pair" android:targetActivity="local\.catbox\.workbench\.MainActivity" android:exported="true" android:permission="android\.permission\.DUMP"/, '配对入口别的 App 进不来');
  assert.match(main, /endsWith\("\.Pair"\)\) return false;\s*String direct/, '配对和本机地址只认那个入口');
  for (const m of [/borrowDev\(String to\) \{\s*if \(!ours\(to\)\)/, /spreadDev\(String from\) \{\s*if \(!ours\(from\)\)/, /giveKey\([^)]*\) \{\s*if \(!ours\(loaded\)\)/, /!loaded\.contains\("\/p\/"\) && ours\(loaded\)/, /isForMainFrame\(\) \|\| ours\(/]) assert.match(main, m, '凭据、钥匙只给配过的电脑，外链不在主页面开');
  assert.doesNotMatch(main, /setCur\("offline"/, '认不出是哪台的离线地址不记');
  assert.match(main, /onRenderProcessGone/); assert.match(methodOf(main, /void onDestroy\(\)/), /dropWeb\(\)/);
  for (const [n, src] of [['MainActivity', main], ['Notify', svc]]) assert.deepEqual(src.split('\n').filter(l => /"[^"]*[\u4e00-\u9fa5][^"]*"/.test(l.replace(/\/\/.*$/, '')) && !/Saver\.t\(|Log\./.test(l)), [], `${n} 的中文都要配英文`);
  for (const f of ['scripts/build-android.sh', 'bin/phone.mjs']) assert.match(await read(f), /Pair/, `${f} 从配对入口带进去`);
  assert.match(svc, /if \(visible \|\| known == null \|\| known\.contains/);
  assert.match(methodOf(main, /void onStart\(\)/), /Notify\.tidy\(this, /); assert.match(methodOf(main, /void onPause\(\)/), /Notify\.tidy\(this, /, '打开、离开时看过的当场撤');
  assert.match(svc, /Saver\.pinned\(/, '自签证书只认配对时的指纹');
  assert.doesNotMatch(svc, /IMPORTANCE_DEFAULT|IMPORTANCE_HIGH/, '安卓通知通道全部静音无震动（IMPORTANCE_LOW）');
  assert.match(svc, /deleteNotificationChannel\(CH_EVENTS_OLD\)/, '升级时删掉旧的响铃震动通道');
  assert.match(svc, /enableVibration\(false\)/, '显式关闭震动');
  assert.match(svc, /setSound\(null, null\)/, '显式静音');
  assert.match(svc, /optBoolean\("onlyAlertOnce", true\)/, '默认仅提醒一次且可由 WebView 配置');
  assert.match(svc, /nm\.notify\(id, ID_EVENT,[^;]*setOnlyAlertOnce\(once\)/, '更新内容不重复提醒');
});

test('设置 › 通用：安卓 App 里能三选一、系统没允许时给去允许；别处不显示；英文不折行不残留中文', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-notify-')), home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`, page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  page.setDefaultTimeout(10000);
  try {
    const d = await (await fetch(`${base}/api/notify`)).json();
    assert.deepEqual([d.busy, d.attention, d.status.text], [0, [], '空闲'], '对话服务没起来也有得显示');
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=zh#general`);
    await page.waitForSelector('#modes .pill');
    assert.equal(await page.locator('#sec-notify').isVisible(), false, '不在安卓 App 里不显示');
    await page.addInitScript(() => {
      const s = { mode: 'events', allowed: true }; window.calls = [];
      const tell = () => window.dispatchEvent(new Event('catbox-notify'));
      window.__catboxKey = 'K';
      window.CatboxAndroid = {
        capabilities: () => JSON.stringify({ version: 2, keyed: true, methods: ['notify.state', 'notify.setMode', 'notify.allow'] }),
        callSync: (m, p, k) => {
          const j = JSON.parse(p || '{}');
          if (m === 'notify.state') return JSON.stringify({ ok: true, data: s });
          if (m === 'notify.setMode') { calls.push([j.mode, k]); s.mode = j.mode; s.allowed = false; tell(); return JSON.stringify({ ok: true, data: true }); }
          if (m === 'notify.allow') { calls.push(['allow', k]); s.allowed = true; tell(); return JSON.stringify({ ok: true, data: true }); }
          return JSON.stringify({ ok: false, error: 'unknown' });
        },
      };
    });
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=en#general`);
    await page.reload();
    const sec = page.locator('#sec-notify'), on = () => sec.locator('[aria-checked="true"]').textContent();
    await sec.waitFor();
    assert.equal(await on(), 'Only when needed', '默认有事才通知');
    assert.equal(await page.locator('#notify-swipe').isVisible(), false);
    await sec.getByRole('radio', { name: 'Always on' }).click();
    assert.equal(await on(), 'Always on');
    assert.match(await page.locator('#notify-swipe').innerText(), /still be alerted/, '选了常驻才写明划掉以后怎样');
    assert.doesNotMatch(await sec.textContent(), /[\u4e00-\u9fa5]/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, '不横向溢出');
    await sec.getByRole('button', { name: 'Allow' }).click();
    assert.equal(await page.locator('#notify-off').isVisible(), false);
    await sec.getByRole('radio', { name: 'Never' }).click();
    assert.equal(await page.locator('#notify-off').isVisible(), false, '选了不通知，不用提系统权限');
    assert.deepEqual(await page.evaluate(() => calls), [['always', 'K'], ['allow', 'K'], ['off', 'K']]);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('藏起了无痕对话的那台手机：照样提醒，只写「无痕对话」，不带名字、编号、正文和在做什么；没藏的照旧', async () => {
  const list = [chat('a', { phase: 'done', doneAt: 5 }), chat('暗号甲', { phase: 'ask', hidden: true }), chat('暗号乙', { phase: 'done', doneAt: 5, hidden: true, notice: '暗号留痕' }), chat('暗号丙', { phase: 'run', hidden: true })];
  let q = 'q1', lang = 'zh', clock = 1000;
  const n = createPhoneNotify({ list: async () => list, snapshot: async id => (id === 'a' ? { items: [{ k: 'ai', text: '好了' }] } : { items: [{ k: 'ask', id: q, done: false, questions: [{ q: '暗号问题' }] }] }), now: () => clock, lang: async () => lang });
  const ask = async on => { clock += 5000; let got; await n.handle({ req: { method: 'GET', headers: { cookie: `catbox_dev=ab; catbox_nohidden=${on}` } }, url: new URL('http://x/api/notify'), send: (_, d) => { got = d; } }); return got; };
  const open = await ask(0);
  assert.deepEqual(open.attention.map(x => [x.id, x.title, x.text]), [['a', '对话a：干完了', '好了'], ['暗号甲', '对话暗号甲：等你回答', '暗号问题'], ['暗号乙', '对话暗号乙：有事要看', '暗号留痕']]);
  const veiled = await ask(1);
  assert.doesNotMatch(JSON.stringify(veiled), /暗号/, '名字、编号、内容一个字都不露');
  assert.deepEqual(veiled.attention.map(x => [x.id, x.title, x.text]), [['a', '对话a：干完了', '好了'], [aliasOf('暗号甲'), '无痕对话', ''], [aliasOf('暗号乙'), '无痕对话', '']]);
  assert.equal(new Set([...open.attention, ...veiled.attention].map(x => x.id)).size, 5, '编号跟没藏时不一样：藏起前弹的、写着名字的那条会被撤掉');
  assert.deepEqual(veiled.status, { title: '无痕对话', text: '3 段等你看', lines: ['无痕对话'] });
  assert.equal(veiled.busy, 1);
  q = 'q2';
  assert.notEqual((await ask(1)).attention[1].key, veiled.attention[1].key, '又问了一个是新的一件事');
  lang = 'en';
  assert.deepEqual((await ask(1)).attention[1], { key: `${aliasOf('暗号甲')}:ask:q2`, id: aliasOf('暗号甲'), title: 'Incognito chat', text: '' });
  assert.match(await read('web/shell.js'), /catbox_nohidden=\$\{showHidden \? 0 : 1\}/);
});
