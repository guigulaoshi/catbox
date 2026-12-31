// 浮窗提词（视频项目录音页 → 外壳 → 安卓 App）：外壳只转同源框发来的稿子、带钥匙调 App；App 声明了浮窗权限和前台服务（桥上要钥匙在 android-share-camera.test.mjs）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from './_browser.mjs';
import { methodOf } from './_java.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = p => readFile(path.join(plat, p), 'utf8');
const browser = await openBrowser();
test.after(() => browser?.close());

test('安卓 App：声明浮窗权限、前台服务（特殊用途）和通知权限；回到猫窝浮窗收起，收起时服务和通知一起撤', async () => {
  const manifest = await read('android/AndroidManifest.xml');
  for (const p of ['SYSTEM_ALERT_WINDOW', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_SPECIAL_USE', 'POST_NOTIFICATIONS']) assert.match(manifest, new RegExp(`android.permission.${p}"`), `缺 ${p}`);
  assert.match(manifest, /<service android:name="\.Prompter"[^>]*android:foregroundServiceType="specialUse"/);
  assert.match(manifest, /PROPERTY_SPECIAL_USE_FGS_SUBTYPE/, '目标 34 的特殊用途前台服务要写用途');
  const main = await read('android/src/local/catbox/workbench/MainActivity.java');
  assert.match(methodOf(main, /void onResume\(\)/), /Prompter\.hide\(this\)/, '回到猫窝就收起浮窗');
  assert.match(main, /INTENT_ACTION_VIDEO_CAMERA/, '打开相机直接进录像');
  const svc = await read('android/src/local/catbox/workbench/Prompter.java');
  assert.match(svc, /TYPE_APPLICATION_OVERLAY/);
  assert.match(svc, /FLAG_NOT_FOCUSABLE/, '浮窗不抢输入，相机照常能点');
  assert.match(methodOf(svc, /static void hide\(Context \w+\)/), /stopService\(/, '回到猫窝时结束前台服务');
  assert.match(methodOf(svc, /void backToCatbox\(\)/), /stopSelf\(\)/, '关浮窗时结束前台服务');
  assert.match(methodOf(svc, /void onDestroy\(\)/), /stopForeground\(STOP_FOREGROUND_REMOVE\)/, '结束时撤下通知');
});

test('外壳转浮窗提词：同源框发来的才转给 App（带钥匙），别的来源、不是字的不理', { skip: !browser && '没有无头浏览器' }, async () => {
  const shell = await read('web/shell.js');
  const line = /^\s*if \(d\?\.catbox === 'prompter'[^\n]*$/m.exec(shell)?.[0];
  assert.ok(line, 'shell.js 里要有转发 prompter 的那一行');
  const page = await browser.newPage();
  try {
    await page.setContent('<p>x</p>');
    await page.evaluate(`window.calls = []; window.__catboxKey = 'K';
      window.CatboxAndroid = {
        capabilities: () => JSON.stringify({ version: 2, keyed: true, methods: ['overlay.show'] }),
        callSync: (m, p, k) => { calls.push([m, JSON.parse(p), k]); return JSON.stringify({ ok: true, data: true }); }
      };
      const nativeSync = (m, p = {}) => JSON.parse(window.CatboxAndroid.callSync(m, JSON.stringify(p), window.__catboxKey)).data;
      window.handle = (e) => { const d = e.data; ${line} };`);
    const origin = await page.evaluate(() => location.origin);
    await page.evaluate(o => { handle({ data: { catbox: 'prompter', text: '稿子', title: '某个视频' }, origin: o }); }, origin);
    await page.evaluate(() => { handle({ data: { catbox: 'prompter', text: '外站的' }, origin: 'https://evil.example' }); handle({ data: { catbox: 'prompter', text: 5 }, origin: location.origin }); });
    assert.deepEqual(await page.evaluate(() => calls), [['overlay.show', { text: '稿子', title: '某个视频' }, 'K']]);
  } finally { await page.close(); }
});
